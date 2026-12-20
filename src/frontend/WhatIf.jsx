import React, { useState } from 'react';
import {
  Box, Button, Heading, Inline, Label, Link, LoadingButton, Lozenge, SectionMessage, Stack, Text, Textfield, xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { stageLabel } from './Flow.jsx';

const card = xcss({
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'border.radius',
  padding: 'space.200',
});

function Found({ impact }) {
  const stage = impact.code && stageLabel(impact.code);
  return (
    <Stack space="space.050">
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Link href={`/browse/${impact.key}`} openNewTab>{impact.key}</Link>
        <Text>{impact.summary}</Text>
        {stage && <Lozenge appearance={stage.appearance} isBold>{stage.label}</Lozenge>}
        <Lozenge appearance="new" isBold>{impact.decision.action}</Lozenge>
      </Inline>
      {impact.evidence.slice(0, 2).map((line) => (
        <Text key={line} size="small" color="color.text.subtle">{line}</Text>
      ))}
    </Stack>
  );
}

function headline({ changed, impacts }) {
  if (!changed) return 'Both say the same thing, so no work would be affected.';
  if (!impacts.length) return 'No tickets you can see look like they depend on this.';
  return impacts.length === 1 ? 'This would reach 1 ticket.' : `This would reach ${impacts.length} tickets.`;
}

/** Tries a decision change out against Jira before anyone makes it. */
export function WhatIf() {
  const [open, setOpen] = useState(false);
  const [before, setBefore] = useState('');
  const [after, setAfter] = useState('');
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const check = async () => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await invoke('preview', { before, after }));
    } catch (e) {
      setError(e.message || 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Text>Thinking of changing a decision? See what it would break first.</Text>
        <Button onClick={() => setOpen(true)}>What would this break?</Button>
      </Inline>
    );
  }

  return (
    <Box xcss={card}>
      <Stack space="space.150">
        <Stack space="space.050">
          <Heading as="h3">What would this break?</Heading>
          <Text color="color.text.subtle">Searches Jira as you. Nothing is changed, flagged or saved.</Text>
        </Stack>
        <Stack space="space.050">
          <Label labelFor="ripple-whatif-before">The decision today</Label>
          <Textfield
            id="ripple-whatif-before"
            placeholder="Store community data in AWS us-east-1 (Virginia)"
            value={before}
            onChange={(e) => setBefore(e.target.value)}
          />
        </Stack>
        <Stack space="space.050">
          <Label labelFor="ripple-whatif-after">What if it said (leave empty to drop the decision)</Label>
          <Textfield
            id="ripple-whatif-after"
            placeholder="Store community data in AWS eu-central-1 (Frankfurt)"
            value={after}
            onChange={(e) => setAfter(e.target.value)}
          />
        </Stack>
        <Inline space="space.100">
          <LoadingButton appearance="primary" isLoading={busy} isDisabled={!before.trim()} onClick={check}>Check</LoadingButton>
          <Button appearance="subtle" isDisabled={busy} onClick={() => setOpen(false)}>Close</Button>
        </Inline>
        {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}
        {result && (
          <Stack space="space.150">
            <Text weight="bold">{headline(result)}</Text>
            {result.impacts.map((impact) => <Found key={impact.key} impact={impact} />)}
          </Stack>
        )}
      </Stack>
    </Box>
  );
}
