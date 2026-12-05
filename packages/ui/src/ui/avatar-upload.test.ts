import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AVATAR_PICK_BYTES, AVATAR_UPLOAD_BYTES, avatarFileError, centreCrop, encodedAvatarError } from './avatar-upload.js';

describe('picking a profile picture', () => {
  it('accepts PNG, JPEG and WebP up to 5 MB', () => {
    for (const type of ['image/png', 'image/jpeg', 'image/webp']) assert.equal(avatarFileError({ type, size: 1000 }), null, type);
    assert.equal(avatarFileError({ type: 'image/png', size: AVATAR_PICK_BYTES }), null);
  });

  it('refuses other types with a clear message', () => {
    for (const type of ['image/gif', 'image/svg+xml', 'application/pdf', '']) {
      assert.equal(avatarFileError({ type, size: 1000 }), 'Choose a PNG, JPEG or WebP image.', type);
    }
  });

  it('refuses oversized and empty files', () => {
    assert.match(avatarFileError({ type: 'image/png', size: AVATAR_PICK_BYTES + 1 }) ?? '', /over 5 MB/);
    assert.match(avatarFileError({ type: 'image/png', size: 0 }) ?? '', /empty/);
  });

  it('checks the encoded picture against the 256 KB bucket limit', () => {
    assert.equal(encodedAvatarError({ size: AVATAR_UPLOAD_BYTES }), null);
    assert.match(encodedAvatarError({ size: AVATAR_UPLOAD_BYTES + 1 }) ?? '', /over 256 KB/);
  });
});

describe('centreCrop', () => {
  it('takes the largest centred square', () => {
    assert.deepEqual(centreCrop(400, 300), { x: 50, y: 0, side: 300 });
    assert.deepEqual(centreCrop(300, 401), { x: 0, y: 50, side: 300 });
    assert.deepEqual(centreCrop(256, 256), { x: 0, y: 0, side: 256 });
  });
});
