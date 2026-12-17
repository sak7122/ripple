import React, { useState } from 'react';
import {
  Box, Button, Link, LoadingButton, Modal, ModalBody, ModalFooter, ModalHeader, ModalTitle,
  ModalTransition, SectionMessage, Stack, Text, xcss,
} from '@forge/react';
import { followUpFor } from '../core/comment.js';

const preview = xcss({
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'border.radius',
  padding: 'space.150',
});

/** Shows the ticket exactly as it will be created, before anything is created. */
function FollowUpModal({ change, impact, onCreate, onClose }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const { summary, doc } = followUpFor(impact.key, { ...change, decision: impact.decision });
  const lines = doc.content.map((paragraph) => paragraph.content.map((node) => node.text).join(''));
  const project = impact.key.slice(0, impact.key.lastIndexOf('-'));

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      await onCreate();
      onClose();
    } catch (e) {
      setError(e.message || 'Something went wrong');
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose}>
      <ModalHeader>
        <ModalTitle>Create a ticket in {project} as you</ModalTitle>
      </ModalHeader>
      <ModalBody>
        <Stack space="space.150">
          {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}
          <Text color="color.text.subtle">This is what Ripple will create, linked to {impact.key}:</Text>
          <Box xcss={preview}>
            <Stack space="space.100">
              <Text weight="bold">{summary}</Text>
              {lines.map((line, i) => <Text key={i}>{line}</Text>)}
            </Stack>
          </Box>
        </Stack>
      </ModalBody>
      <ModalFooter>
        <Button appearance="subtle" isDisabled={busy} onClick={onClose}>Cancel</Button>
        <LoadingButton appearance="primary" isLoading={busy} onClick={create}>Create ticket</LoadingButton>
      </ModalFooter>
    </Modal>
  );
}

/** The ticket for the work a change calls for: a button until it exists, then a link to it. */
export function FollowUp({ change, impact, actions }) {
  const [asking, setAsking] = useState(false);
  if (impact.followUp) {
    return (
      <Box>
        <Text>
          Follow-up ticket: <Link href={`/browse/${impact.followUp}`} openNewTab>{impact.followUp}</Link>
        </Text>
      </Box>
    );
  }
  if (impact.status !== 'open' && impact.status !== 'confirmed') return null;
  return (
    <Box>
      <Button isDisabled={actions.busy} onClick={() => setAsking(true)}>
        {impact.decision.action === 'Plan a migration' ? 'Create migration ticket' : 'Create follow-up ticket'}
      </Button>
      <ModalTransition>
        {asking && (
          <FollowUpModal
            change={change}
            impact={impact}
            onClose={() => setAsking(false)}
            onCreate={() => actions.followUp(change, impact)}
          />
        )}
      </ModalTransition>
    </Box>
  );
}
