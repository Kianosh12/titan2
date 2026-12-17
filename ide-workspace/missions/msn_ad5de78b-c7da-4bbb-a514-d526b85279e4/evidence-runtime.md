# t1 runtime evidence

- URL: http://127.0.0.1:8000/ (dev_server_start static-html port 8000)
- browser_navigate: HTTP 200, title «ورود به بسلز», console_errors=[]
- browser_eval: formCount=1, inputCount=2, direction=rtl, button «ورود به بسلز»; empty submit => aria-invalid=true both, errorVisible=true, focusId=identifier, statusHidden=true, console_errors=[]
- Local puppeteer check: mobile scrollWidth=390 clientWidth=390; desktop scrollWidth=1280 clientWidth=1280
