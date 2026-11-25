// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { Attachment, AttachmentInfo, AttachmentPreview, AttachmentRemove, Attachments } from './attachments.js';
import { UiKitProvider } from './kit.js';

afterEach(cleanup);

it('shows thumbnails through the kit, names, and a remove button', () => {
  const onRemove = vi.fn();
  const useAttachmentUrl = (url: string | undefined) => ({ url: url?.replace('private:', 'blob:') });
  render(
    <UiKitProvider kit={{ useAttachmentUrl }}>
      <Attachments variant="inline">
        <Attachment data={{ id: '1', type: 'file', filename: 'chart.png', mediaType: 'image/png', url: 'private:chart' }} onRemove={onRemove}>
          <AttachmentPreview />
          <AttachmentInfo />
          <AttachmentRemove />
        </Attachment>
        <Attachment data={{ id: '2', type: 'file', filename: 'demo.mp4', mediaType: 'video/mp4', url: 'private:demo' }}>
          <AttachmentPreview />
          <AttachmentInfo />
          <AttachmentRemove />
        </Attachment>
      </Attachments>
    </UiKitProvider>,
  );
  expect(screen.getByRole('img', { name: 'chart.png' }).getAttribute('src')).toBe('blob:chart');
  expect(screen.getByText('demo.mp4')).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Open demo.mp4' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
  expect(onRemove).toHaveBeenCalledOnce();
});
