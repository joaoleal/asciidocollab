import { showCurrentImages } from '@/lib/preview/image-revisions';

const DIRECTORY = 'https://api.test/projects/p1/images';

function rendered(...sources: string[]): HTMLElement {
  const root = document.createElement('div');
  for (const source of sources) {
    const image = document.createElement('img');
    image.setAttribute('src', source);
    root.append(image);
  }
  return root;
}

function sourcesOf(root: HTMLElement): Array<string | null> {
  return [...root.querySelectorAll('img')].map((image) => image.getAttribute('src'));
}

describe('showCurrentImages', () => {
  it('gives a changed image a new address, found by its decoded and resolved path', () => {
    const root = rendered(`${DIRECTORY}/New%20Folder/a.png`, `${DIRECTORY}/chapters/../arch.png`);
    const revisions = new Map([['New Folder/a.png', 7], ['arch.png', 8]]);

    showCurrentImages(root, DIRECTORY, (path) => revisions.get(path));

    expect(sourcesOf(root)).toEqual([`${DIRECTORY}/New%20Folder/a.png?revision=7`, `${DIRECTORY}/arch.png?revision=8`]);
  });

  it('replaces the revision of an image that changed again', () => {
    const root = rendered(`${DIRECTORY}/arch.png?revision=7`);

    showCurrentImages(root, DIRECTORY, () => 9);

    expect(sourcesOf(root)).toEqual([`${DIRECTORY}/arch.png?revision=9`]);
  });

  it('leaves unchanged images and images from elsewhere alone', () => {
    const elsewhere = [
      'https://example.com/projects/p1/images/arch.png',
      'https://api.test/projects/p2/images/arch.png',
      'data:image/png;base64,AAAA',
    ];
    const root = rendered(...elsewhere);
    showCurrentImages(root, DIRECTORY, () => 9);
    expect(sourcesOf(root)).toEqual(elsewhere);

    const unchanged = rendered(`${DIRECTORY}/arch.png`);
    showCurrentImages(unchanged, DIRECTORY, () => undefined);
    expect(sourcesOf(unchanged)).toEqual([`${DIRECTORY}/arch.png`]);
  });
});
