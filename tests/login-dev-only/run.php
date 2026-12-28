<?php
declare(strict_types=1);
// Usage: php tests/login-dev-only/run.php   (needs pdo_sqlite, e.g. inside the dev image)
// The PHP login answers on dev.* only; on every other host it is a 404 without a session cookie and
// without touching the database. Fail loud: exit 1 on the first broken expectation.

$root = dirname(__DIR__, 2);
$tmp = sys_get_temp_dir() . '/login-dev-only-' . getmypid();

function copy_tree(string $from, string $to): void {
  if (!is_dir($to) && !mkdir($to, 0700, true)) throw new RuntimeException("mkdir $to");
  foreach (scandir($from) as $f) {
    if ($f === '.' || $f === '..') continue;
    if (is_dir("$from/$f")) copy_tree("$from/$f", "$to/$f");
    elseif (!copy("$from/$f", "$to/$f")) throw new RuntimeException("copy $from/$f");
  }
}

function remove_tree(string $dir): void {
  foreach (scandir($dir) as $f) {
    if ($f === '.' || $f === '..') continue;
    is_dir("$dir/$f") ? remove_tree("$dir/$f") : unlink("$dir/$f");
  }
  rmdir($dir);
}

foreach (['.auth', 'api/auth', 'includes'] as $dir) copy_tree("$root/$dir", "$tmp/$dir");
copy("$root/enternity.php", "$tmp/enternity.php") || throw new RuntimeException('copy enternity.php');
// No database from a local checkout: every run starts without one.
if (is_file("$tmp/.auth/auth.sqlite")) unlink("$tmp/.auth/auth.sqlite");

$sock = stream_socket_server('tcp://127.0.0.1:0');
$addr = stream_socket_get_name($sock, false);
fclose($sock);
$server = proc_open([PHP_BINARY, '-S', $addr, '-t', $tmp], [1 => ['file', '/dev/null', 'w'], 2 => ['file', '/dev/null', 'w']], $pipes);
register_shutdown_function(function () use ($server, $tmp) {
  proc_terminate($server);
  proc_close($server);
  remove_tree($tmp);
});
for ($i = 0; ; $i++) {
  $c = @fsockopen('tcp://' . $addr);
  if ($c) { fclose($c); break; }
  if ($i > 100) throw new RuntimeException('php -S did not start');
  usleep(50000);
}

function get(string $path, string $host, string $cookie = ''): array {
  global $addr;
  $ctx = stream_context_create(['http' => [
    'ignore_errors' => true,
    'follow_location' => 0,
    'header' => "Host: $host\r\n" . ($cookie ? "Cookie: $cookie\r\n" : ''),
  ]]);
  $body = file_get_contents("http://$addr$path", false, $ctx);
  if ($body === false) throw new RuntimeException("request failed: $path");
  $headers = $http_response_header;
  return [(int) explode(' ', $headers[0])[1], (bool) preg_grep('/^Set-Cookie:/i', $headers), $body];
}

function check(bool $ok, string $what): void {
  if (!$ok) { fwrite(STDERR, "FAIL: $what\n"); exit(1); }
  echo "ok: $what\n";
}

$paths = ['/enternity.php', '/api/auth/login.php', '/api/auth/logout.php', '/api/auth/me.php', '/api/auth/setup.php'];
foreach (['www.0nefinity.love', '0nefinity.com', 'devx.example', 'notdev.0nefinity.love'] as $host) {
  foreach ($paths as $path) {
    [$status, $cookie] = get($path, $host, 'PHPSESSID=stale');
    check($status === 404 && !$cookie, "$host$path is 404 without cookie (got $status)");
  }
}
check(!is_file("$tmp/.auth/auth.sqlite"), 'no database access outside dev.*');

$db = new PDO("sqlite:$tmp/.auth/auth.sqlite");
$db->exec(file_get_contents("$tmp/.auth/schema.sql"));
unset($db);
[$status, $cookie, $body] = get('/enternity.php', 'dev.0nefinity.love');
check($status === 200 && $cookie && str_contains($body, '/api/auth/'), "dev login page unchanged (got $status)");
check(get('/api/auth/me.php', 'DEV.0nefinity.love')[0] === 401, 'dev me is 401 without session');
foreach (['login', 'logout', 'setup'] as $name) {
  check(get("/api/auth/$name.php", 'dev.0nefinity.love')[0] === 405, "dev $name answers GET with 405");
}
