'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { NotebookDB } = require('../electron/db.cjs');
const { createNotebookServer, listenWithFallback } = require('../electron/server.cjs');

async function reqJson(base, urlPath, options = {}) {
  const res = await fetch(`${base}${urlPath}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

async function run() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkbrush-e2e-'));
  console.log('[E2E] Temp data dir:', tempDir);

  let db = new NotebookDB(tempDir);
  const server = createNotebookServer(db, path.join(__dirname, '..', 'dist'));
  const port = await listenWithFallback(server, '127.0.0.1', 9101, 9120);
  const base = `http://127.0.0.1:${port}`;
  console.log('[E2E] Test server running on', base);

  try {
    // 1. Health & welcome seed
    const health = await reqJson(base, '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.ok, true);

    const seededFolders = await reqJson(base, '/api/folders');
    assert.ok(seededFolders.data.length >= 2, 'Should seed welcome folders');
    const seededNotes = await reqJson(base, '/api/notes');
    assert.ok(seededNotes.data.length >= 2, 'Should seed welcome notes');
    console.log('[PASS] Health check & welcome seed');

    // 2. Folder hierarchy, cycle prevention, safe delete
    const fParent = await reqJson(base, '/api/folders', {
      method: 'POST',
      body: JSON.stringify({ name: '测试父分组', parent_id: '' }),
    });
    assert.equal(fParent.status, 200);

    const fChild = await reqJson(base, '/api/folders', {
      method: 'POST',
      body: JSON.stringify({ name: '测试子分组', parent_id: fParent.data.folder_id }),
    });
    assert.equal(fChild.status, 200);

    // Cycle check: cannot move parent into its own child
    const cycleRes = await reqJson(base, `/api/folders/${fParent.data.folder_id}`, {
      method: 'PATCH',
      body: JSON.stringify({ parent_id: fChild.data.folder_id }),
    });
    assert.equal(cycleRes.status, 400, 'Moving folder into descendant must return 400');

    // Put a note inside parent folder
    const nInParent = await reqJson(base, '/api/notes', {
      method: 'POST',
      body: JSON.stringify({
        folder_id: fParent.data.folder_id,
        title: '将被保留的笔记',
        html: '<p>安全删除分组测试</p>',
      }),
    });
    assert.equal(nInParent.status, 200);

    // Safe delete parent folder => child folder & note promoted to root ''
    const delParent = await reqJson(base, `/api/folders/${fParent.data.folder_id}`, {
      method: 'DELETE',
    });
    assert.equal(delParent.status, 200);
    assert.equal(delParent.data.movedFolders, 1);
    assert.equal(delParent.data.movedNotes, 1);

    const noteAfter = await reqJson(base, `/api/notes/${nInParent.data.note_id}`);
    assert.equal(noteAfter.data.folder_id, '', 'Note should be promoted to root, never deleted');

    // Folder sibling reorder & cycle rejection via /api/folders/reorder
    const fReA = (await reqJson(base, '/api/folders', { method: 'POST', body: JSON.stringify({ name: '重排A' }) })).data;
    const fReB = (await reqJson(base, '/api/folders', { method: 'POST', body: JSON.stringify({ name: '重排B' }) })).data;
    const fReC = (await reqJson(base, '/api/folders', { method: 'POST', body: JSON.stringify({ name: '重排C' }) })).data;
    const fReBChild = (await reqJson(base, '/api/folders', {
      method: 'POST',
      body: JSON.stringify({ name: '重排B子组', parent_id: fReB.folder_id }),
    })).data;
    const badReorder = await reqJson(base, '/api/folders/reorder', {
      method: 'POST',
      body: JSON.stringify({ parent_id: fReBChild.folder_id, ordered_folder_ids: [fReB.folder_id] }),
    });
    assert.equal(badReorder.status, 400, 'Reorder creating cycle must return 400');

    const rootBefore = (await reqJson(base, '/api/folders')).data.filter((f) => !f.parent_id).map((f) => f.folder_id);
    const desired = [fReC.folder_id, fReA.folder_id, fReB.folder_id, ...rootBefore.filter((id) => ![fReA.folder_id, fReB.folder_id, fReC.folder_id].includes(id))];
    const reorderOk = await reqJson(base, '/api/folders/reorder', {
      method: 'POST',
      body: JSON.stringify({ parent_id: '', ordered_folder_ids: desired }),
    });
    assert.equal(reorderOk.status, 200);
    const rootAfter = (await reqJson(base, '/api/folders')).data.filter((f) => !f.parent_id).map((f) => f.folder_id);
    assert.deepEqual(rootAfter.slice(0, 3), [fReC.folder_id, fReA.folder_id, fReB.folder_id], 'Folder reorder should persist');
    console.log('[PASS] Folder cycle prevention, reorder & safe delete');

    // 3. Strict manual sort_order lock
    const fOrder = await reqJson(base, '/api/folders', {
      method: 'POST',
      body: JSON.stringify({ name: '排序测试组' }),
    });
    const n1 = (await reqJson(base, '/api/notes', {
      method: 'POST',
      body: JSON.stringify({ folder_id: fOrder.data.folder_id, title: '第一篇', html: '<p>A</p>' }),
    })).data;
    const n2 = (await reqJson(base, '/api/notes', {
      method: 'POST',
      body: JSON.stringify({ folder_id: fOrder.data.folder_id, title: '第二篇', html: '<p>B</p>' }),
    })).data;
    const n3 = (await reqJson(base, '/api/notes', {
      method: 'POST',
      body: JSON.stringify({ folder_id: fOrder.data.folder_id, title: '第三篇', html: '<p>C</p>' }),
    })).data;

    // Wait 15ms so any timestamp change is detectable
    await new Promise((r) => setTimeout(r, 20));
    // Edit n1 title/html/important/remark -> sort_order MUST stay 0!
    const n1Edited = (await reqJson(base, `/api/notes/${n1.note_id}`, {
      method: 'PUT',
      body: JSON.stringify({ title: '第一篇（已改）', html: '<p>AA</p>', important: true, remark: '重要' }),
    })).data;
    assert.equal(n1Edited.sort_order, 0, 'Editing note must NOT alter sort_order');

    const beforeReorder = (await reqJson(base, `/api/notes/${n3.note_id}`)).data;
    await new Promise((r) => setTimeout(r, 20));

    // Reorder manually to [n3, n1, n2] -> updated_at MUST stay identical!
    const reordered = await reqJson(base, '/api/notes/reorder', {
      method: 'POST',
      body: JSON.stringify({
        folder_id: fOrder.data.folder_id,
        ordered_note_ids: [n3.note_id, n1.note_id, n2.note_id],
      }),
    });
    assert.equal(reordered.status, 200);

    const listAfter = (await reqJson(base, '/api/notes')).data.filter(
      (n) => n.folder_id === fOrder.data.folder_id
    );
    assert.deepEqual(
      listAfter.map((n) => n.note_id),
      [n3.note_id, n1.note_id, n2.note_id],
      'Manual drag order must be respected'
    );
    const afterReorder = (await reqJson(base, `/api/notes/${n3.note_id}`)).data;
    assert.equal(
      afterReorder.updated_at,
      beforeReorder.updated_at,
      'Reordering notes must NOT modify updated_at'
    );
    console.log('[PASS] Manual sort_order lock & preserved updated_at');

    // 4. Image upload & disk storage (no base64 in DB)
    const tinyPngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const imgUp = await reqJson(base, '/api/images', {
      method: 'POST',
      body: JSON.stringify({
        data: `data:image/png;base64,${tinyPngB64}`,
        fileName: 'shot.png',
        ownerId: n1.note_id,
      }),
    });
    assert.equal(imgUp.status, 200);
    assert.ok(fs.existsSync(path.join(tempDir, 'note_images', imgUp.data.file_name)));

    const imgGet = await fetch(`${base}${imgUp.data.url}`);
    assert.equal(imgGet.status, 200);

    // Path traversal blocked
    const evilGet = await fetch(`${base}/note-img/..%2Fuser_notes.db`);
    assert.equal(evilGet.status, 404);

    // Host prefix stripped on save
    const savedWithImg = (await reqJson(base, `/api/notes/${n1.note_id}`, {
      method: 'PUT',
      body: JSON.stringify({
        html: `<p><img src="http://127.0.0.1:8899/note-img/${imgUp.data.file_name}" data-note-img="${imgUp.data.file_name}" /> 并排图</p>`,
      }),
    })).data;
    assert.ok(!savedWithImg.html.includes('127.0.0.1'), 'Host prefix should be normalized out');
    assert.ok(!savedWithImg.html.includes('data:image'), 'No base64 stored in DB');
    console.log('[PASS] Image disk storage, traversal defense & portable HTML');

    // 5. MacBrush vector drawing save & reload
    const drwSave = await reqJson(base, '/api/drawings', {
      method: 'POST',
      body: JSON.stringify({
        note_id: n1.note_id,
        png_base64: `data:image/png;base64,${tinyPngB64}`,
        base_image_file_name: imgUp.data.file_name,
        board_mode: 'whiteboard',
        canvas_width: 1200,
        canvas_height: 760,
        elements: [
          { id: 'e1', type: 'arrow', color: '#ff3b30', width: 4, start: { x: 10, y: 10 }, end: { x: 200, y: 150 } },
        ],
      }),
    });
    assert.equal(drwSave.status, 200);
    const drwGet = await reqJson(base, `/api/drawings/${drwSave.data.drawing_id}`);
    assert.equal(drwGet.status, 200);
    assert.equal(drwGet.data.elements.length, 1);
    assert.equal(drwGet.data.base_image_file_name, imgUp.data.file_name);

    // Regression test: editing the seeded SVG drawing (drw_welcome_demo) must save as .png with image/png header
    const demoEdit = await reqJson(base, '/api/drawings', {
      method: 'POST',
      body: JSON.stringify({
        drawing_id: 'drw_welcome_demo',
        note_id: 'note_welcome_1',
        png_base64: `data:image/png;base64,${tinyPngB64}`,
        base_image_file_name: '',
        board_mode: 'whiteboard',
        canvas_width: 1200,
        canvas_height: 440,
        elements: [{ id: 'w_edit', type: 'arrow', color: '#ff3b30', width: 4, start: { x: 1, y: 1 }, end: { x: 50, y: 50 } }],
      }),
    });
    assert.equal(demoEdit.status, 200);
    assert.ok(demoEdit.data.png_file_name.endsWith('.png'), `Expected .png extension, got ${demoEdit.data.png_file_name}`);
    const demoGet = await fetch(`${base}${demoEdit.data.url}`);
    assert.equal(demoGet.status, 200);
    assert.equal(demoGet.headers.get('content-type'), 'image/png');
    const demoBytes = Buffer.from(await demoGet.arrayBuffer());
    assert.equal(demoBytes[0], 0x89);
    assert.equal(demoBytes[1], 0x50);
    console.log('[PASS] MacBrush vector drawing persistence, reload & SVG->PNG edit regression');

    // 6. Search (FTS5 + CJK substring), soft delete to recycle bin & restore
    const searchRes = await reqJson(base, '/api/notes?q=' + encodeURIComponent('并排图'));
    assert.ok(searchRes.data.some((n) => n.note_id === n1.note_id), 'Search should find CJK content');

    const delNote = await reqJson(base, `/api/notes/${n2.note_id}`, { method: 'DELETE' });
    assert.equal(delNote.status, 200);
    const trashList = await reqJson(base, '/api/notes?trash=1');
    assert.ok(trashList.data.some((n) => n.note_id === n2.note_id));

    const restoreRes = await reqJson(base, `/api/notes/${n2.note_id}/restore`, { method: 'POST' });
    assert.equal(restoreRes.status, 200);
    const activeAfterRestore = await reqJson(base, '/api/notes');
    assert.ok(activeAfterRestore.data.some((n) => n.note_id === n2.note_id));
    console.log('[PASS] Search, recycle bin soft-delete & restore');

    // 7. Open real user .md files if available
    const specPath = 'Z:\\独立图文笔记本_现有功能与规格说明.md';
    if (fs.existsSync(specPath)) {
      const mdOpen = await reqJson(base, '/api/md/open', {
        method: 'POST',
        body: JSON.stringify({ filePath: specPath }),
      });
      assert.equal(mdOpen.status, 200);
      assert.ok(mdOpen.data.content.includes('独立「个人图文笔记本」'));
      console.log('[PASS] Open real .md spec file:', specPath);
    }

    const brushReadme = 'Z:\\MacBrush\\README.md';
    if (fs.existsSync(brushReadme)) {
      const mdOpen2 = await reqJson(base, '/api/md/open', {
        method: 'POST',
        body: JSON.stringify({ filePath: brushReadme }),
      });
      assert.equal(mdOpen2.status, 200);
      const assetRes = await fetch(
        `${base}/api/local-asset?base=${encodeURIComponent(mdOpen2.data.baseDir)}&rel=${encodeURIComponent('docs/preview.png')}`
      );
      assert.equal(assetRes.status, 200);
      console.log('[PASS] Open real MacBrush README.md & local asset streaming');
    }

    // 8. Rolling backup verification
    db.close();
    db = new NotebookDB(tempDir);
    const backups = fs.readdirSync(path.join(tempDir, 'backups')).filter((f) => f.endsWith('.db'));
    assert.ok(backups.length >= 1, 'Rolling backup should be created on restart');
    console.log('[PASS] Rolling backup created:', backups[0]);

    console.log('\n✅ ALL E2E TESTS PASSED!');
  } finally {
    server.close();
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('❌ E2E FAILED:', err);
  process.exit(1);
});
