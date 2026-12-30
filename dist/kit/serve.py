"""Serve a check through the output-check adapter.

    python serve.py --check customer_score_check.py --access authenticated

Keys come only from MILLWORK_VERIFIER_KEYS, never from arguments. This is the
smallest runnable placement. In an application you already deploy, mount
``create_output_check_wsgi_app`` or ``create_output_check_asgi_app`` at your
check's path instead; the adapter behaves the same either way.

``--tls-cert`` and ``--tls-key`` serve HTTPS directly, which lets the Node
compatibility kit's deployed test reach a loopback endpoint. In production,
terminate TLS at the ingress you already run.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import re
import ssl
import sys
from pathlib import Path
from socketserver import ThreadingMixIn
from wsgiref.simple_server import WSGIRequestHandler, WSGIServer, make_server

from millwork_output_check import (
    ADAPTER_NAME,
    ADAPTER_VERSION,
    authenticated_access,
    create_output_check_asgi_app,
    create_output_check_wsgi_app,
    keys_from_environment,
    public_access,
)

CREDENTIAL_ARGUMENT = re.compile(r"^--(key|token|secret|password|bearer|api-key|credential)", re.IGNORECASE)


def load_check(path: str):
    location = Path(path).resolve()
    # A check usually imports modules that sit beside it.
    if str(location.parent) not in sys.path:
        sys.path.insert(0, str(location.parent))
    specification = importlib.util.spec_from_file_location(location.stem, location)
    if specification is None or specification.loader is None:
        raise SystemExit(f"Could not load the check module {path}.")
    module = importlib.util.module_from_spec(specification)
    sys.modules[location.stem] = module
    specification.loader.exec_module(module)
    if not callable(getattr(module, "run_hard_check", None)) or not callable(getattr(module, "score_quality", None)):
        raise SystemExit("The check module must define run_hard_check and score_quality.")
    return module


class _ThreadingWSGIServer(ThreadingMixIn, WSGIServer):
    daemon_threads = True


class _QuietHandler(WSGIRequestHandler):
    # A socket timeout ends a reading thread the adapter has already answered
    # with 408, so a stalled sender cannot hold a thread forever.
    timeout = 15

    def log_message(self, format, *args):  # noqa: A002 - signature is inherited
        return


def _not_found(start_response):
    body = json.dumps({"error": "not_found"}, separators=(",", ":")).encode()
    start_response("404 Not Found", [("content-type", "application/json"), ("content-length", str(len(body)))])
    return [body]


def main() -> None:
    parser = argparse.ArgumentParser(description="Serve a check through the Millwork output-check adapter.")
    parser.add_argument("--check", required=True, help="Python file defining run_hard_check and score_quality")
    parser.add_argument("--access", required=True, choices=["public", "authenticated"])
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--path", default="/millwork-check")
    parser.add_argument("--server", choices=["wsgi", "asgi"], default="wsgi")
    parser.add_argument("--tls-cert")
    parser.add_argument("--tls-key")
    for argument in sys.argv[1:]:
        if CREDENTIAL_ARGUMENT.match(argument):
            raise SystemExit("Keys are not accepted as arguments. Set MILLWORK_VERIFIER_KEYS in the environment instead.")
    options = parser.parse_args()
    if bool(options.tls_cert) != bool(options.tls_key):
        raise SystemExit("Pass both --tls-cert and --tls-key, or neither.")

    check = load_check(options.check)
    access = authenticated_access(keys_from_environment()) if options.access == "authenticated" else public_access()
    route = options.path

    if options.server == "asgi":
        try:
            import uvicorn
        except ImportError:
            raise SystemExit("--server asgi needs uvicorn installed.") from None
        check_app = create_output_check_asgi_app(
            access=access, run_hard_check=check.run_hard_check, score_quality=check.score_quality
        )

        async def application(scope, receive, send):
            if scope["type"] == "http" and scope.get("path") == route:
                await check_app(scope, receive, send)
                return
            if scope["type"] == "lifespan":
                while True:
                    message = await receive()
                    if message["type"] == "lifespan.startup":
                        await send({"type": "lifespan.startup.complete"})
                    elif message["type"] == "lifespan.shutdown":
                        await send({"type": "lifespan.shutdown.complete"})
                        return
            body = b'{"error":"not_found"}'
            await send({"type": "http.response.start", "status": 404, "headers": [(b"content-type", b"application/json")]})
            await send({"type": "http.response.body", "body": body})

        print(f"{ADAPTER_NAME} {ADAPTER_VERSION} (asgi) on {options.host}:{options.port}{route}", flush=True)
        uvicorn.run(
            application,
            host=options.host,
            port=options.port,
            log_level="warning",
            access_log=False,
            ssl_certfile=options.tls_cert,
            ssl_keyfile=options.tls_key,
        )
        return

    check_app = create_output_check_wsgi_app(
        access=access, run_hard_check=check.run_hard_check, score_quality=check.score_quality
    )

    def application(environ, start_response):
        if environ.get("PATH_INFO") == route:
            return check_app(environ, start_response)
        return _not_found(start_response)

    server = make_server(options.host, options.port, application, server_class=_ThreadingWSGIServer, handler_class=_QuietHandler)
    if options.tls_cert:
        context = ssl.create_default_context(ssl.Purpose.CLIENT_AUTH)
        context.load_cert_chain(options.tls_cert, options.tls_key)
        server.socket = context.wrap_socket(server.socket, server_side=True)
    print(f"{ADAPTER_NAME} {ADAPTER_VERSION} (wsgi) on {options.host}:{server.server_port}{route}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
