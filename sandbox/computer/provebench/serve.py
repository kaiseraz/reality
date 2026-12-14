"""The Provebench app on a bot's computer: its viewer at /, the benches in ~/workspace/lab at /bundles/.

Listens on 127.0.0.1 only; the bundles are the files Reality copied from the bench runs (and any a
bot keeps there itself). Standard library only.
"""
import http.server
import json
import os
import socketserver

APP = "/opt/reality/provebench/app"
LAB = os.environ.get("PROVEBENCH_LAB", "/home/gem/workspace/lab")
PORT = 7070
TYPES = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript",
    ".css": "text/css",
    ".json": "application/json",
    ".glb": "model/gltf-binary",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".step": "application/step",
    ".pdf": "application/pdf",
    ".csv": "text/csv",
}


def inside(root, rel):
    path = os.path.realpath(os.path.join(root, rel.lstrip("/")))
    return path if path == root or path.startswith(root + os.sep) else None


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send(self, code, body, kind="text/plain", cache="no-store"):
        self.send_response(code)
        self.send_header("Content-Type", kind)
        self.send_header("Cache-Control", cache)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        url = self.path.split("?")[0]
        if url in ("/bundles/", "/bundles/index.json"):
            names = []
            if os.path.isdir(LAB):
                for d in os.listdir(LAB):
                    full = os.path.join(LAB, d)
                    if any(os.path.exists(os.path.join(full, f)) for f in ("scene.json", "live.json")):
                        names.append((os.path.getmtime(full), d))
            # The newest bench first: the one being worked on.
            body = json.dumps([d for _, d in sorted(names, reverse=True)]).encode()
            return self.send(200, body, "application/json")
        if url.startswith("/bundles/"):
            root, rel = os.path.realpath(LAB), url[len("/bundles/"):]
        else:
            root, rel = APP, url if url != "/" else "/index.html"
        path = inside(root, rel)
        if not path or not os.path.isfile(path):
            return self.send(404, b"not found")
        with open(path, "rb") as f:
            body = f.read()
        kind = TYPES.get(os.path.splitext(path)[1].lower(), "application/octet-stream")
        # Only the built files with a hash in their name keep: the page itself is asked for each time,
        # so a new computer image never opens an old page that points at files it no longer has.
        keep = root == APP and "/assets/" in rel
        self.send(200, body, kind, "max-age=3600" if keep else "no-store")


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


if __name__ == "__main__":
    os.makedirs(LAB, exist_ok=True)
    Server(("127.0.0.1", PORT), Handler).serve_forever()
