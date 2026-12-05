import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ClaudeSignIn } from './sign-in.js';

/** A stand-in for `claude auth login`: prints what it prints, then answers pasted codes. */
const FAKE = `
process.stdout.write("Opening browser to sign in…\\nIf the browser didn't open, visit: https://claude.com/cai/oauth/authorize?code=true\\nPaste code here if prompted > ");
process.stdin.setEncoding('utf8');
process.stdin.on('data', (line) => {
  const code = line.trim();
  if (code === 'good') { console.log('Login successful.'); process.exit(0); }
  if (code === 'boom') { process.stderr.write('Token exchange failed: server said no\\n', () => process.exit(1)); return; }
  process.stdout.write('Invalid code. Please make sure the full code was copied.\\nPaste code here if prompted > ');
});
process.on('SIGTERM', () => process.exit(143));
`;

function signIn() {
  const finished: Array<string | null> = [];
  let done: () => void = () => undefined;
  const ended = new Promise<void>((resolve) => (done = resolve));
  const s = new ClaudeSignIn((error) => {
    finished.push(error);
    done();
  }, [process.execPath, '-e', FAKE]);
  return { s, finished, ended };
}

const settle = () => new Promise((r) => setTimeout(r, 150));

describe('signing Claude Code in from the office', () => {
  it('finds the sign-in link, and finishes cleanly with a good code', async () => {
    const { s, finished, ended } = signIn();
    const started = await s.start();
    assert.equal(started.running, true);
    assert.equal(started.url, 'https://claude.com/cai/oauth/authorize?code=true');
    s.submitCode('good');
    await ended;
    assert.deepEqual(finished, [null]);
    assert.equal(s.state().running, false);
    assert.equal(s.state().error, null);
  });

  it('says what the sign-in said about a wrong code, and keeps waiting', async () => {
    const { s } = signIn();
    await s.start();
    s.submitCode('nope');
    await settle();
    assert.equal(s.state().note, 'Invalid code. Please make sure the full code was copied.');
    assert.equal(s.state().running, true);
    s.cancel();
  });

  it('reports a failed sign-in by its message, never by the link', async () => {
    const { s, finished, ended } = signIn();
    await s.start();
    s.submitCode('boom');
    await ended;
    assert.deepEqual(finished, ['Token exchange failed: server said no']);
  });

  it('does not call a cancel a failure, even though the CLI exits with a code', async () => {
    const { s, finished, ended } = signIn();
    await s.start();
    s.cancel();
    await ended;
    assert.deepEqual(finished, [null]);
  });

  it('turns away an empty code, and a code with no sign-in waiting', () => {
    const { s } = signIn();
    assert.throws(() => s.submitCode('  '), /Paste the code/);
    assert.throws(() => s.submitCode('good'), /No sign-in is waiting/);
  });
});
