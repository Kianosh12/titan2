# Browser probe run (real Chromium over HTTP)
Date: current session
Server: node server.js on 127.0.0.1:8455 (own static server, PORT env)
Probe: http://127.0.0.1:8455/tests/browser-probe.html (same-origin iframe harness)
Command: /opt/pw-browsers/chromium-1248/chrome-linux64/chrome --headless=new --no-sandbox --disable-gpu --virtual-time-budget=9000 --dump-dom <probe url>
Result: allPassed=true, 13/13 checks, consoleErrors=[]
