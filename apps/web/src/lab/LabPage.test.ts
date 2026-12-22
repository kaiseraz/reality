import { describe, expect, it } from 'vitest';
import { fileSize, orderedFiles } from './LabPage.tsx';

describe('lab downloads', () => {
  it('puts the build plan first, then the model, then the rest by name', () => {
    const f = (name: string) => ({ id: name, name, mediaType: '', sizeBytes: 1 });
    const names = orderedFiles(
      ['cover.png', 'rocket_bom.csv', 'model.glb', 'model.step', 'buildplan.pdf'].map(f),
    ).map((x) => x.name);
    expect(names).toEqual([
      'buildplan.pdf',
      'model.step',
      'model.glb',
      'rocket_bom.csv',
      'cover.png',
    ]);
  });
  it('says sizes the way people read them', () => {
    expect(fileSize(512)).toBe('512 B');
    expect(fileSize(820 * 1024)).toBe('820 KB');
    expect(fileSize(3.4 * 1024 * 1024)).toBe('3.4 MB');
  });
});
