import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

function preview(text) {
  const run = spawnSync(process.execPath, [new URL('./send-support-reply.mjs', import.meta.url).pathname,
    '--to', 'preview@example.com', '--subject', 'Preview', '--text', text, '--dry-run'],
    { env: { ...process.env, RESEND_API_KEY: 'preview-only' }, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout).payload;
}

test('tracked links are clickable with readable labels and intact destinations', () => {
  const payload = preview('Try [View the demo](https://autolister.app/?utm_source=margeo&utm_medium=partner).');
  assert.match(payload.html, /<a href="https:\/\/autolister.app\/\?utm_source=margeo&amp;utm_medium=partner"[^>]*>View the demo<\/a>/);
  assert.doesNotMatch(payload.html, /\[View the demo\]/);
});

test('bare URLs become links without exposing query strings in visible text', () => {
  const payload = preview('- https://autolister.app/?utm_source=margeo&utm_medium=partner');
  assert.match(payload.html, /<a href="https:\/\/autolister.app\/\?utm_source=margeo&amp;utm_medium=partner"[^>]*>autolister.app\/<\/a>/);
});

test('HTML and unsafe link syntax cannot inject executable markup', () => {
  const payload = preview('<img src=x onerror=alert(1)> [unsafe](javascript:alert(1))');
  assert.doesNotMatch(payload.html, /href="javascript:|<img src=x/);
  const images = payload.html.match(/<img [^>]+>/g);
  assert.equal(images.length, 1);
  assert.ok(images[0].includes('src="https://autolister.app/home-listings/arch-128.png"'));
  assert.match(payload.html, /&lt;img/);
});

test('support replies use the current wordmark and a plain inbox preview', () => {
  const {html, text, reply_to} = preview('Try [Chrome](https://example.com/?utm_source=test).\n\n> Hello');
  assert.match(html, />AutoLister<\/td>/);
  assert.match(html, />Try Chrome\. &gt; Hello<\/div>/);
  assert.doesNotMatch(html, /#(?:6d42c7|764ba2)|&lt;p style=|Unsubscribe/i);
  assert.ok(html.includes('https://example.com/?utm_source=test'));
  assert.ok(text.includes('[Chrome]'));
  assert.deepEqual(reply_to, ['support@autolister.app']);
});

for (const mode of ['pending', 'complete']) {
  test('privacy ' + mode + ' renders branded HTML alongside text without sending', () => {
    const run = spawnSync(process.execPath, [new URL('./send-privacy-reply.mjs', import.meta.url).pathname,
      '--to', 'preview@example.com', '--mode', mode, '--name', '<test> [site](https://example.com)', '--dry-run'],
      {env:{...process.env, RESEND_API_KEY:'preview-only'},encoding:'utf8'});
    assert.equal(run.status, 0, run.stderr);
    const {payload, dryRun} = JSON.parse(run.stdout);
    assert.ok(dryRun);
    assert.ok(payload.html.includes('src="https://autolister.app/home-listings/arch-128.png"'));
    assert.ok(payload.html.includes('Hi &lt;test&gt; [site](https://example.com),'));
    assert.ok(payload.text.includes('Hi <test> [site](https://example.com),'));
    assert.doesNotMatch(payload.html, /<test>|Unsubscribe|href="https:\/\/example\.com/);
    assert.match(payload.html, mode === 'pending' ? /now processing/ : /now been completed/);
  });
}
