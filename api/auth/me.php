<?php
declare(strict_types=1);

// The PHP login exists on dev.* only. Elsewhere it is not there: decide before any session or database access.
if (strncmp(strtolower($_SERVER['HTTP_HOST'] ?? ''), 'dev.', 4) !== 0) {
  http_response_code(404);
  exit;
}
require_once __DIR__ . '/../../.auth/bootstrap.php';
require_once __DIR__ . '/../../.auth/csrf.php';

// No session cookie: answer without starting a session, so anonymous visitors
// (tools/editor.js asks on every dev page) never get a PHPSESSID.
if (empty($_COOKIE[session_name()])) {
  json_response(['error' => 'unauthenticated'], 401);
}
auth_session_start();
if (empty($_SESSION['uid'])) {
  json_response(['error' => 'unauthenticated'], 401);
}
$st = auth_db()->prepare('SELECT username, role FROM users WHERE id = ?');
$st->execute([$_SESSION['uid']]);
$u = $st->fetch();
if (!$u) {
  json_response(['error' => 'unauthenticated'], 401);
}
// csrf: tools/editor.js needs it for the logout button in the menu.
json_response(['user' => $u, 'csrf' => csrf_token()]);
