import React, { useCallback, useEffect, useState } from 'react';
import {
  Box, Button, Checkbox, Heading, Inline, Link, Lozenge, SectionMessage, Spinner, Stack, Text,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { BlastRadius } from './BlastRadius.jsx';
import { Flow, stageLabel } from './Flow.jsx';

const REVIEW = { confirmed: 'success', dismissed: 'default', open: 'moved' };

function Impact({ change, impact, onDecide, busy, showIssue }) {
  const [includeWording, setIncludeWording] = useState(false);
  return (
    <Stack space="space.050">
      <Inline space="space.100" alignBlock="center">
        {showIssue && <Link href={`/browse/${impact.key}`} openNewTab>{impact.key}</Link>}
        {showIssue && <Text>{impact.summary}</Text>}
        <Lozenge appearance={impact.level === 'likely' ? 'removed' : 'inprogress'}>{impact.level}</Lozenge>
        <Lozenge appearance={REVIEW[impact.status]}>{impact.status === 'open' ? 'needs review' : impact.status}</Lozenge>
        {impact.code && <Lozenge appearance={stageLabel(impact.code).appearance}>{stageLabel(impact.code).label}</Lozenge>}
      </Inline>
      {impact.status !== 'dismissed' && (
        <Text><Text weight="bold">{impact.decision.action}.</Text> {impact.decision.why}</Text>
      )}
      {impact.evidence.map((line) => <Text key={line}>• {line}</Text>)}
      {impact.status !== 'dismissed' && <BlastRadius issueId={impact.id} pageId={change.pageId} code={impact.code} />}
      {impact.status === 'open' && (
        <Checkbox
          label={`Put the old and new wording in the comment. Everyone who can see ${impact.key} will be able to read it.`}
          isChecked={includeWording}
          onChange={() => setIncludeWording(!includeWording)}
        />
      )}
      {impact.status === 'open' && (
        <Inline space="space.100">
          <Button appearance="primary" isDisabled={busy} onClick={() => onDecide(change.id, impact.key, 'confirmed', includeWording)}>
            Confirm and comment
          </Button>
          <Button appearance="subtle" isDisabled={busy} onClick={() => onDecide(change.id, impact.key, 'dismissed')}>
            Not affected
          </Button>
        </Inline>
      )}
    </Stack>
  );
}

function Reset({ change, onReset, busy }) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <Box>
        <Button appearance="subtle" isDisabled={busy} onClick={() => setAsking(true)}>Reset demo</Button>
      </Box>
    );
  }
  return (
    <SectionMessage appearance="warning">
      <Stack space="space.100">
        <Text>
          This edits the page back to "{change.before}", clears the flags for this change and deletes the comments
          Ripple posted about it.
        </Text>
        <Inline space="space.100">
          <Button appearance="warning" isLoading={busy} onClick={() => onReset(change)}>Reset</Button>
          <Button appearance="subtle" isDisabled={busy} onClick={() => setAsking(false)}>Cancel</Button>
        </Inline>
      </Stack>
    </SectionMessage>
  );
}

export function ImpactList({ showIssue, refresh = 0 }) {
  const [changes, setChanges] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => setChanges(await invoke('listChanges')), []);
  const fail = (e) => setError(e.message || 'Something went wrong');

  useEffect(() => { load().catch(fail); }, [load, refresh]);

  const act = async (name, payload) => {
    setBusy(true);
    setError(null);
    try {
      await invoke(name, payload);
      await load();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const onDecide = (changeId, issueKey, verdict, includeWording = false) =>
    act('decide', { changeId, issueKey, verdict, includeWording });
  const onReset = (change) => act('resetDemo', { changeId: change.id, pageId: change.pageId });

  if (!changes && !error) return <Spinner label="Loading" />;

  return (
    <Stack space="space.300">
      {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}
      {changes?.length === 0 && (
        <SectionMessage appearance="information">
          <Text>
            No decision changes affect this view. Add a decision to a Confluence page with /decision,
            publish it, then edit and publish it again.
          </Text>
        </SectionMessage>
      )}
      {changes?.map((change) => (
        <Box key={change.id} padding="space.100">
          <Stack space="space.150">
            <Heading as="h3">{change.pageTitle}</Heading>
            <Text>Before: {change.before}</Text>
            <Text>{change.after ? `Now: ${change.after}` : 'Now: decision removed'}</Text>
            <Link href={change.pageUrl} openNewTab>Open decision page</Link>
            {showIssue && <Flow impacts={change.impacts} />}
            {change.impacts.map((impact) => (
              <Impact key={impact.key} change={change} impact={impact} onDecide={onDecide} busy={busy} showIssue={showIssue} />
            ))}
            {showIssue && change.resettable && <Reset change={change} onReset={onReset} busy={busy} />}
          </Stack>
        </Box>
      ))}
    </Stack>
  );
}
