from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from functools import partial
import sys
import time

class FixtureHandler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.0"

    def end_headers(self):
        # The fixture is intentionally fetched from the extension background
        # context, not the page origin. Expose the response for the GM XHR test.
        self.send_header("Access-Control-Allow-Origin", self.headers.get("Origin", "*"))
        self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "content-type, authorization")
        self.send_header("Access-Control-Expose-Headers", "*")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        if self.path == "/xhr.txt":
            print("XHR request Origin=%r headers=%r" % (self.headers.get("Origin"), dict(self.headers)), flush=True)
            chunks = [b"Shim GM_xmlhttpRequest ", b"response text fixture.\n"]
            body = b"".join(chunks)
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Connection", "close")
            self.end_headers()
            self.close_connection = True
            for chunk in chunks:
                self.wfile.write(chunk)
                self.wfile.flush()
                time.sleep(0.2)
            self.log_request(200)
            return
        super().do_GET()

    def log_message(self, format, *args):
        print("%s - %s" % (self.address_string(), format % args), flush=True)

if __name__ == "__main__":
    port = int(sys.argv[1])
    handler = partial(FixtureHandler, directory="tests/e2e/android/fixture")
    server = ThreadingHTTPServer(("0.0.0.0", port), handler)
    print("Serving Android E2E fixtures on 0.0.0.0:%d" % port, flush=True)
    server.serve_forever()
