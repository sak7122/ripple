import React, { useState } from 'react';
import {
  Box, Button, Checkbox, LoadingButton, Modal, ModalBody, ModalFooter, ModalHeader, ModalTitle,
  SectionMessage, Stack, Text, xcss,
} from '@forge/react';
import { commentDoc } from '../core/comment.js';

const preview = xcss({
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'border.radius',
  padding: 'space.150',
});

/** Shows the comment exactly as it will be posted, before anything is posted. */
export function ConfirmModal({ change, impact, onPost, onClose }) {
  const [includeWording, setIncludeWording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const doc = commentDoc({ ...change, decision: impact.decision }, { includeWording });
  const lines = doc.content.map((paragraph) => paragraph.content.map((node) => node.text).join(''));

  const post = async () => {
    setBusy(true);
    setError(null);
    try {
      await onPost(includeWording);
      onClose();
    } catch (e) {
      setError(e.message || 'Something went wrong');
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose}>
      <ModalHeader>
        <ModalTitle>Comment on {impact.key} as you</ModalTitle>
      </ModalHeader>
      <ModalBody>
        <Stack space="space.150">
          {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}
          <Text color="color.text.subtle">This is what Ripple will post:</Text>
          <Box xcss={preview}>
            <Stack space="space.100">
              {lines.map((line, i) => <Text key={i}>{line}</Text>)}
            </Stack>
          </Box>
          <Stack space="space.050">
            <Checkbox
              label="Include the old and new wording"
              isChecked={includeWording}
              onChange={() => setIncludeWording(!includeWording)}
            />
            <Text size="small" color="color.text.subtle">
              Everyone who can see {impact.key} will be able to read it, even without access to the page.
            </Text>
          </Stack>
        </Stack>
      </ModalBody>
      <ModalFooter>
        <Button appearance="subtle" isDisabled={busy} onClick={onClose}>Cancel</Button>
        <LoadingButton appearance="primary" isLoading={busy} onClick={post}>Post comment</LoadingButton>
      </ModalFooter>
    </Modal>
  );
}
