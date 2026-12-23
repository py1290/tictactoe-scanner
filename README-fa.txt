سرویس اسکن عکس (مدل 640) — روی Railway جدا از سرور بازی

۱) یک ریپوی جدید GitHub بساز (مثلا tictactoe-scanner) و این‌ها رو بریز توش:
     index.mjs ، package.json ، models/640m_int8.onnx
۲) توی Railway: New → GitHub Repo → همین ریپو.
۳) توی Variables همین سرویس:   SCANNER_KEY = یک رمز طولانی تصادفی (حداقل ۱۶ حرف)
۴) Settings → Networking → Generate Domain (آدرس عمومی بگیر).
۵) توی Variables سرویس **بازی** (tictactoe-server):
     SCANNER_URL = https://آدرس-اسکنر.up.railway.app
     SCANNER_KEY = همون رمز بالا
۶) لاگ سرویس اسکنر باید بنویسه:  [scanner] آماده
