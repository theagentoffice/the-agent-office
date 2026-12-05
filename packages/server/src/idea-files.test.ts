import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { Agent, HireRequest } from './protocol.js';

// An idea's files go in the state folder, which is read once on import, so
// these tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-idea-files-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;
const { EventBus } = await import('./bus.js');
const { openDb, Repositories } = await import('./db/index.js');
const { IdeaService } = await import('./ideas.js');
const { MAX_UPLOAD_BYTES, ideaFilesDir } = await import('./uploads.js');

after(() => rmSync(home, { recursive: true, force: true }));

const upload = (name: string, mimeType: string, content: string | Buffer) => ({
  name,
  mimeType,
  data: Buffer.from(content).toString('base64'),
});

const prd = () => upload('prd.pdf', 'application/pdf', '%PDF-1.7 the PRD');
const mock = () => upload('mock.png', 'image/png', 'png bytes');

function board(path = ':memory:') {
  const repos = new Repositories(openDb(path));
  const bus = new EventBus();
  const hired: HireRequest[] = [];
  const planners = {
    deskFree: () => true,
    hireSpace: () => ({ id: 'main', name: 'Main' }),
    spaceFull: () => false,
    hire: async (req: HireRequest) => {
      hired.push(req);
      return { id: 'a-planner' } as Agent;
    },
    fire: async () => undefined,
  };
  return { ideas: new IdeaService(repos, bus, null, undefined, planners), repos, hired };
}

const onDisk = (id: number, file: string) => readFileSync(join(ideaFilesDir(id), file), 'utf8');

describe("an idea's files", () => {
  it('are saved with its repos, and both are there after a reload', () => {
    const path = join(home, 'reload.db');
    const first = board(path);
    const idea = first.ideas.add('Saved filters', 'From the PRD.', ['/repos/web', '/repos/api'], [prd(), mock()]);
    assert.deepEqual(idea.attachments.map((a) => [a.name, a.mimeType, a.size]), [
      ['prd.pdf', 'application/pdf', 16],
      ['mock.png', 'image/png', 9],
    ]);

    const again = board(path);
    const [back] = again.ideas.list();
    assert.deepEqual(back?.repos, ['/repos/web', '/repos/api']);
    assert.deepEqual(back?.attachments, idea.attachments);
    assert.equal(onDisk(idea.id, back!.attachments[0]!.file), '%PDF-1.7 the PRD');
  });

  it('are refused over 25 MB in all, leaving no idea behind', () => {
    const { ideas } = board();
    const big = upload('dump.log', 'text/plain', Buffer.alloc(MAX_UPLOAD_BYTES + 1));
    assert.throws(() => ideas.add('Too much', '', [], [big]), /more than 25 MB/);
    assert.deepEqual(ideas.list(), []);
    assert.throws(() => ideas.add('Malformed', '', [], [{ name: 'x.txt' }]), /name and its data/);
  });

  it('can be added and removed in Edit, the removed ones deleted', () => {
    const { ideas } = board();
    const idea = ideas.add('Saved filters', '', [], [prd(), mock()]);
    const [pdf, png] = idea.attachments;
    const edited = ideas.update(idea.id, {
      removeAttachments: [png!.file],
      attachments: [upload('notes.md', 'text/markdown', '# Notes'), upload('sizes.xlsx', 'application/vnd.ms-excel', 'xlsx')],
    });
    assert.deepEqual(edited.attachments.map((a) => a.name), ['prd.pdf', 'notes.md', 'sizes.xlsx']);
    assert.equal(edited.attachments[0]?.file, pdf!.file);
    assert.equal(existsSync(join(ideaFilesDir(idea.id), png!.file)), false);
    assert.equal(onDisk(idea.id, edited.attachments[1]!.file), '# Notes');
  });

  it('survive edits that land in the same millisecond, replacing a file or adding one of the same name', (t) => {
    t.mock.method(Date, 'now', () => 1_800_000_000_000);
    const { ideas } = board();
    const notes = (text: string) => upload('notes.md', 'text/markdown', text);
    const idea = ideas.add('Saved filters', '', [], [notes('first')]);
    const old = idea.attachments[0]!.file;

    // Replaced in the same millisecond it was added: the new copy stays, the old one goes.
    const replaced = ideas.update(idea.id, { removeAttachments: [old], attachments: [notes('second')] });
    assert.equal(replaced.attachments.length, 1);
    assert.notEqual(replaced.attachments[0]!.file, old);
    assert.equal(onDisk(idea.id, replaced.attachments[0]!.file), 'second');
    assert.equal(existsSync(join(ideaFilesDir(idea.id), old)), false);

    // Added again under the same name: both kept, each its own file.
    const appended = ideas.update(idea.id, { attachments: [notes('third')] });
    const files = appended.attachments.map((a) => a.file);
    assert.equal(new Set(files).size, 2);
    assert.deepEqual(files.map((f) => onDisk(idea.id, f)), ['second', 'third']);
  });

  it('count the ones kept toward the 25 MB, and a refused edit changes nothing', () => {
    const { ideas, repos } = board();
    const idea = ideas.add('Saved filters', '', [], [upload('half.bin', '', Buffer.alloc(MAX_UPLOAD_BYTES / 2))]);
    const more = upload('more.bin', '', Buffer.alloc(MAX_UPLOAD_BYTES / 2 + 1));
    assert.throws(() => ideas.update(idea.id, { title: 'Renamed', attachments: [more] }), /more than 25 MB/);
    assert.equal(repos.getIdea(idea.id)?.title, 'Saved filters');
    assert.deepEqual(repos.getIdea(idea.id)?.attachments, idea.attachments);
    // Taking the first off makes room.
    const swapped = ideas.update(idea.id, { removeAttachments: [idea.attachments[0]!.file], attachments: [more] });
    assert.deepEqual(swapped.attachments.map((a) => a.name), ['more.bin']);
  });

  it('stay through archiving and restoring, with the repos', () => {
    const { ideas } = board();
    const idea = ideas.add('Saved filters', '', ['/repos/web'], [prd()]);
    ideas.update(idea.id, { archived: true });
    const back = ideas.update(idea.id, { archived: false });
    assert.deepEqual(back.repos, ['/repos/web']);
    assert.deepEqual(back.attachments, idea.attachments);
    assert.equal(onDisk(idea.id, back.attachments[0]!.file), '%PDF-1.7 the PRD');
  });

  it('go to the Planner with the hire, named in its brief', async () => {
    const { ideas, hired } = board();
    const idea = ideas.add('Saved filters', '', ['/repos/web'], [prd(), mock()]);
    await ideas.shape(idea.id, '/repos/web');
    assert.deepEqual(hired[0]?.attachments, [prd(), mock()]);
    assert.match(hired[0]?.task ?? '', /^Files: prd\.pdf, mock\.png\./m);
  });

  it('stop the shaping when one has gone missing from the Mac', async () => {
    const { ideas, repos, hired } = board();
    const idea = ideas.add('Saved filters', '', [], [prd()]);
    rmSync(join(ideaFilesDir(idea.id), idea.attachments[0]!.file));
    await assert.rejects(ideas.shape(idea.id, null), /prd\.pdf is missing/);
    assert.equal(hired.length, 0);
    assert.equal(repos.getIdea(idea.id)?.lane, 'inbox');
  });
});
