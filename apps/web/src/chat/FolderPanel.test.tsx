// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { KnowledgeFolder } from '@reality/schemas';
import { FolderView } from './FolderPanel.tsx';

afterEach(cleanup);
const FOLDER: KnowledgeFolder = {
  title: 'Race car',
  pages: 12,
  updatedAt: '2027-01-01T00:00:00Z',
  parts: [
    {
      name: 'brake disc',
      shapes: [
        [
          [0, 0],
          [10, 0],
          [10, 10],
        ],
      ],
      findings: [
        {
          kind: 'rule',
          title: 'Brakes',
          text: 'It must not exceed 330 mm.',
          url: 'https://r.example',
          link: 'https://r.example#page=7',
          source: 'Regulations',
          page: 7,
        },
      ],
      gaps: [],
    },
    {
      name: 'rear wing',
      shapes: [
        [
          [20, 0],
          [30, 0],
          [30, 10],
        ],
      ],
      findings: [
        {
          kind: 'cad',
          title: 'Wing',
          text: 'wing.step',
          url: 'https://w.example',
          link: 'javascript:alert(1)',
          source: 'Somewhere',
        },
      ],
      gaps: ['No drawing found in public'],
    },
  ],
};

describe('the knowledge folder in the workbench', () => {
  it('shows a part when it is picked in the plan, with its gaps and the way to the source', () => {
    render(<FolderView folder={FOLDER} pictureOf={(n) => n} />);
    const way = () => screen.getByText('Open at this place').getAttribute('href');
    expect(way()).toBe('https://r.example#page=7');
    expect(screen.queryByText('No drawing found in public')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'rear wing' }));
    expect(screen.getByText('No drawing found in public')).toBeTruthy();
    // An address from a page that is none of the web is not offered.
    expect(way()).toBeNull();
  });
});
