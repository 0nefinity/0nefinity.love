<?php
declare(strict_types=1);

// The PHP login exists on dev.* only. Elsewhere it is not there: decide before any session or database access.
if (strncmp(strtolower($_SERVER['HTTP_HOST'] ?? ''), 'dev.', 4) !== 0) {
  http_response_code(404);
  exit;
}
require_once __DIR__ . '/.auth/bootstrap.php';
require_once __DIR__ . '/.auth/csrf.php';

auth_session_start();

$next  = $_GET['next'] ?? '/';
$next  = is_string($next) && preg_match('#^/(?!/)[A-Za-z0-9/_.%~-]*$#', $next) ? $next : '/';

// Already logged in? Back to where the login was asked for.
if (!empty($_SESSION['uid'])) {
  header('Location: ' . $next);
  exit;
}

$setup = setup_mode_active();

$csrf = csrf_token();

// The include files carry Apache SSI; readfile() from PHP would send the directives raw and break the head
// (stylesheet link cut off, menu unstyled). Render the subset the includes use.
function render_include(string $file, string $uri): string {
  $t = file_get_contents($file);
  $host = $_SERVER['HTTP_HOST'] ?? '';
  $t = preg_replace_callback('@<!--#if expr="%\{(\w+)\} (=~|!~) /(.*?)/" -->(.*?)<!--#endif -->@s',
    function ($m) use ($uri, $host) {
      $v = $m[1] === 'REQUEST_URI' ? $uri : $host;
      $hit = preg_match('~' . str_replace('~', '\\~', $m[3]) . '~', $v) === 1;
      return $hit === ($m[2] === '=~') ? $m[4] : '';
    }, $t);
  $t = preg_replace('~<!--#config [^>]*-->~', '', $t);
  $t = preg_replace_callback('~<!--#flastmod virtual="([^"]+)" -->~',
    fn($m) => (string) @filemtime(__DIR__ . '/' . ltrim($m[1], '/')), $t);
  if (str_contains($t, '<!--#')) {
    throw new RuntimeException('unsupported SSI directive in ' . basename($file));
  }
  return $t;
}
?>
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title><?= $setup ? 'Setup' : 'Enter' ?> 0nefinity</title>
<?= render_include(__DIR__ . '/includes/something-in-the-head.html', '/enternity') ?>
  <style>
    .enter-wrap { display:flex; min-height:100svh; min-height:100dvh; align-items:center; justify-content:center; padding:max(12px,min(4vw,24px)); box-sizing:border-box; }
    .enter-card, .enter-card * { white-space:normal; }
    .enter-card { max-width:420px; width:100%; padding:0 .5rem; box-sizing:border-box; display:flex; flex-direction:column; gap:clamp(.75rem,3.2svh,1.75rem); }
    .enter-card h1 { margin:0 0 .25rem; font-size:clamp(2rem,10vw,2.75rem); line-height:1.15; text-align:center; }
    .enter-card .sentence { margin:0 0 clamp(.5rem,3svh,2rem); font-size:clamp(1.25rem,5vw,1.5rem); line-height:1.3; }
    @keyframes shake { 0%,100%{transform:translateX(0)} 20%{transform:translateX(-6px)} 40%{transform:translateX(6px)} 60%{transform:translateX(-4px)} 80%{transform:translateX(4px)} }
    .shake { animation:shake .35s ease-in-out; }
    @media (prefers-reduced-motion:reduce) { .shake { animation:none; opacity:.5; } }
    .enter-card .sub { opacity:.7; font-size:.875rem; margin:0 0 .75rem; }
    .enter-card label { display:block; margin:0; font-size:1rem; }
    .enter-card input[type=text], .enter-card input[type=password] {
      width:100%; margin-top:.5rem; padding:12px 14px; font-size:18px; min-height:56px;
      background:transparent; color:var(--text-color);
      border:1.5px solid var(--text-color); border-radius:9999px;
      box-sizing:border-box; padding-left:1.4rem;
    }
    .pw-row { position:relative; margin-top:.5rem; }
    .enter-card .pw-row input { margin-top:0; padding-right:56px; }
    .eye-btn {
      position:absolute; right:6px; top:50%; transform:translateY(-50%);
      width:44px; height:44px; padding:0; display:flex; align-items:center; justify-content:center;
      background:transparent; color:var(--text-color); border:0; border-radius:9999px;
      cursor:pointer; -webkit-tap-highlight-color:transparent;
    }
    .eye-btn, .eye-btn:hover, .eye-btn:active, .eye-btn:focus { background:transparent !important; box-shadow:none !important; -webkit-tap-highlight-color:transparent; }
    .eye-btn svg { width:24px; height:24px; display:block; }
    .eye-btn:focus { outline:none; }
    .eye-btn:focus-visible { outline:2px solid var(--text-color); outline-offset:-2px; }
    .submit-btn {
      width:100%; margin-top:.25rem; min-height:56px;
      background:var(--text-color); color:var(--bg-color);
      border:0; border-radius:9999px; cursor:pointer; font-size:1rem;
    }
    .submit-btn:disabled { opacity:.5; cursor:wait; }
    .error-slot { font-size:.875rem; opacity:.8; }
    .error-slot:empty { display:none; }
    code { font-size:.8rem; word-break:break-all; }
    @media (max-height:640px) { .enter-card { gap:.5rem; } .enter-card input[type=text], .enter-card input[type=password], .submit-btn { min-height:46px; } .enter-card h1 { font-size:1.75rem; } .enter-card .sentence { font-size:1rem; margin-bottom:.25rem; } }
  </style>
</head>
<body>
<?= render_include(__DIR__ . '/includes/something-in-the-body.html', '/enternity') ?>
  <div class="enter-wrap">
    <form class="enter-card" id="enter-form"
          method="post"
          action="<?= $setup ? '/api/auth/setup' : '/api/auth/login' ?>">
      <?php if ($setup): ?>
        <h1>Setup 0nefinity</h1>
        <p class="sub">First run. Read your setup-token from<br><code>.auth/setup-token</code> on the server</p>
        <?= csrf_field() ?>
        <label>Username
          <input type="text" name="username" value="<?= htmlspecialchars(FIXED_USERNAME) ?>" readonly autocomplete="username">
        </label>
        <label>Setup token
          <input type="text" name="token" autocomplete="off" required>
        </label>
        <label>New password (min <?= PW_MIN_LEN ?> chars)
          <div class="pw-row">
            <input type="password" name="password" id="pw" autocomplete="new-password" required minlength="<?= PW_MIN_LEN ?>">
            <button type="button" class="eye-btn" id="eye" aria-label="show password"></button>
          </div>
        </label>
        <label>Confirm password
          <input type="password" name="password_confirm" autocomplete="new-password" required minlength="<?= PW_MIN_LEN ?>">
        </label>
        <button type="submit" class="submit-btn">Setup</button>
      <?php else: ?>
        <h1>Enter 0nefinity</h1>
        <p class="sentence">enter username and password and press enter to enter 0nefinity</p>
        <?= csrf_field() ?>
        <input type="hidden" name="next" value="<?= htmlspecialchars($next) ?>">
        <label>Username
          <input type="text" name="username" autocomplete="username" required>
        </label>
        <label>Password
          <div class="pw-row">
            <input type="password" name="password" id="pw" autocomplete="current-password" required>
            <button type="button" class="eye-btn" id="eye" aria-label="show password"></button>
          </div>
        </label>
        <button type="submit" class="submit-btn">Enter</button>
      <?php endif; ?>
      <div class="error-slot" id="err" role="alert"></div>
    </form>
  </div>

<script>
  const eye = document.getElementById('eye');
  const pw  = document.getElementById('pw');
  // Swap the icon later by replacing these two constants.
  const EYE_OPEN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 12S5.5 5 12 5s10.5 7 10.5 7-4 7-10.5 7S1.5 12 1.5 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  const EYE_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 12S5.5 5 12 5s10.5 7 10.5 7-4 7-10.5 7S1.5 12 1.5 12z"/><circle cx="12" cy="12" r="3"/><path d="M3 3l18 18"/></svg>';
  const paintEye = () => {
    const shown = pw.type === 'text';
    eye.innerHTML = shown ? EYE_OFF : EYE_OPEN;
    eye.setAttribute('aria-label', shown ? 'hide password' : 'show password');
  };
  if (eye) { eye.addEventListener('click', () => { pw.type = pw.type === 'password' ? 'text' : 'password'; paintEye(); }); paintEye(); }

  const form = document.getElementById('enter-form');
  const err  = document.getElementById('err');
  // Gag page: failures get no text, only a shake and console.error.
  function fail(msg) {
    console.error(msg);
    form.classList.remove('shake'); void form.offsetWidth; form.classList.add('shake');
  }
  async function enter(e) {
    e.preventDefault();
    err.textContent = '';
    const btn = form.querySelector('.submit-btn');
    btn.disabled = true;
    const fd = new FormData(form);
    const body = Object.fromEntries(fd.entries());
    try {
      const r = await fetch(form.action, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(body),
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.ok) {
        window.location.href = j.redirect || '/';
        return;
      }
      fail(j.error || 'Falsche Logindaten');
    } catch (ex) {
      fail('Netzwerk-Fehler');
    } finally {
      btn.disabled = false;
    }
  }
  form.addEventListener('submit', enter);
</script>
</body>
</html>
