from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from functools import partial
import sys

class FixtureHandler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def end_headers(self):
        # The fixture is intentionally fetched from the extension background
        # context, not the page origin. Expose the response for the GM XHR test.
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "*")
        self.send_header("Access-Control-Expose-Headers", "*")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def log_message(self, format, *args):
        print("%s - %s" % (self.address_string(), format % args), flush=True)

if __name__ == "__main__":
    port = int(sys.argv[1])
    handler = partial(FixtureHandler, directory="tests/e2e/android/fixture")
    server = ThreadingHTTPServer(("0.0.0.0", port), handler)
    print("Serving Android E2E fixtures on 0.0.0.0:%d" % port, flush=True)
    server.serve_forever()
