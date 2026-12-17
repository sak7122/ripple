import React, { useCallback, useEffect, useState } from 'react';
import {
  Box, Button, Heading, Inline, Link, Lozenge, ModalTransition, SectionMessage, Spinner, Stack,
  Tab, TabList, TabPanel, Tabs, Text, xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { byReview } from '../core/view.js';
import { BlastRadius } from './BlastRadius.jsx';
import { ConfirmModal } from './ConfirmModal.jsx';
import { Diff } from './Diff.jsx';
import { Flow, stageLabel } from './Flow.jsx';

/** The changes the viewer may see, and the things they can do about them. */
export function useChanges(refresh = 0) {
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
    } finally {
      setBusy(false);
    }
  };

  return {
    changes,
    error,
    busy,
    // Rejects, so the dialog that asked can show what went wrong.
    confirm: (change, impact, includeWording) =>
      act('decide', { changeId: change.id, issueKey: impact.key, verdict: 'confirmed', includeWording }),
    dismiss: (change, impact) =>
      act('decide', { changeId: change.id, issueKey: impact.key, verdict: 'dismissed' }).catch(fail),
    reset: (change) => act('resetDemo', { changeId: change.id, pageId: change.pageId }).catch(fail),
  };
}

const card = xcss({
  borderColor: 'color.border',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderRadius: 'border.radius',
  padding: 'space.200',
});
const note = xcss({
  backgroundColor: 'color.background.neutral',
  borderRadius: 'border.radius',
  padding: 'space.150',
});

function Review({ change, impact, actions }) {
  const [asking, setAsking] = useState(false);
  if (impact.status === 'confirmed') return <Lozenge appearance="success">Confirmed</Lozenge>;
  if (impact.status === 'dismissed') return <Lozenge>Not affected</Lozenge>;
  return (
    <Inline space="space.100" shouldWrap>
      <Button appearance="primary" isDisabled={actions.busy} onClick={() => setAsking(true)}>Confirm and comment</Button>
      <Button isDisabled={actions.busy} onClick={() => actions.dismiss(change, impact)}>Not affected</Button>
      <ModalTransition>
        {asking && (
          <ConfirmModal
            change={change}
            impact={impact}
            onClose={() => setAsking(false)}
            onPost={(includeWording) => actions.confirm(change, impact, includeWording)}
          />
        )}
      </ModalTransition>
    </Inline>
  );
}

function Why({ impact }) {
  return (
    <Box xcss={note}>
      <Stack space="space.075">
        <Text weight="bold">Why Ripple flagged it</Text>
        <Text>{impact.decision.why}</Text>
        {impact.evidence.map((line) => <Text key={line}>{line}</Text>)}
      </Stack>
    </Box>
  );
}

function TicketCard({ change, impact, actions }) {
  const [open, setOpen] = useState(false);
  const stage = impact.code && stageLabel(impact.code);
  return (
    <Box xcss={card}>
      <Stack space="space.100" alignInline="start">
        <Heading as="h4">{impact.decision.action}</Heading>
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Link href={`/browse/${impact.key}`} openNewTab>{impact.key}</Link>
          <Text>{impact.summary}</Text>
          {stage ? <Lozenge appearance={stage.appearance} isBold>{stage.label}</Lozenge> : <Lozenge>no code linked</Lozenge>}
          <Lozenge appearance={impact.level === 'likely' ? 'removed' : 'inprogress'}>{impact.level}</Lozenge>
        </Inline>
        <Button appearance="subtle" spacing="compact" onClick={() => setOpen(!open)}>
          {open ? 'Hide why' : 'Why flagged?'}
        </Button>
        {open && <Why impact={impact} />}
        {open && impact.status !== 'dismissed' && <BlastRadius issueId={impact.id} pageId={change.pageId} code={impact.code} />}
        <Review change={change} impact={impact} actions={actions} />
      </Stack>
    </Box>
  );
}

function Reset({ change, actions }) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <Box>
        <Button appearance="subtle" isDisabled={actions.busy} onClick={() => setAsking(true)}>Reset demo</Button>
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
          <Button appearance="warning" isLoading={actions.busy} onClick={() => actions.reset(change)}>Reset</Button>
          <Button appearance="subtle" isDisabled={actions.busy} onClick={() => setAsking(false)}>Cancel</Button>
        </Inline>
      </Stack>
    </SectionMessage>
  );
}

const TABS = [
  { id: 'open', label: 'Needs review', empty: 'Nothing is waiting for review.' },
  { id: 'confirmed', label: 'Confirmed', empty: 'Nothing has been confirmed yet.' },
  { id: 'dismissed', label: 'Not affected', empty: 'Nothing has been marked not affected.' },
];

function ChangeCard({ change, actions }) {
  const groups = byReview(change.impacts);
  return (
    <Box xcss={card}>
      <Stack space="space.200">
        <Inline space="space.100" alignBlock="center" spread="space-between" shouldWrap>
          <Heading as="h3">{change.pageTitle}</Heading>
          <Link href={change.pageUrl} openNewTab>Open decision page</Link>
        </Inline>
        <Diff before={change.before} after={change.after} />
        <Flow impacts={change.impacts} />
        <Tabs id={`ripple-${change.id}-${change.version}`}>
          <TabList>
            {TABS.map((tab) => <Tab key={tab.id}>{`${tab.label}  ${groups[tab.id].length}`}</Tab>)}
          </TabList>
          {TABS.map((tab) => (
            <TabPanel key={tab.id}>
              <Box paddingBlockStart="space.150">
                <Stack space="space.150">
                  {groups[tab.id].length === 0 && <Text color="color.text.subtle">{tab.empty}</Text>}
                  {groups[tab.id].map((impact) => (
                    <TicketCard key={impact.key} change={change} impact={impact} actions={actions} />
                  ))}
                </Stack>
              </Box>
            </TabPanel>
          ))}
        </Tabs>
        {change.resettable && <Reset change={change} actions={actions} />}
      </Stack>
    </Box>
  );
}

/** Every changed decision with the work it affects, for the Ripple page. */
export function ImpactList({ actions }) {
  const { changes, error } = actions;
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
      {changes?.map((change) => <ChangeCard key={change.id} change={change} actions={actions} />)}
    </Stack>
  );
}

const STEPS = [
  { stage: null, label: 'Ticket' },
  { stage: 'review', label: 'Pull request' },
  { stage: 'merged', label: 'Merged' },
  { stage: 'deployed', label: 'Deployed' },
  { stage: 'live', label: 'Production' },
];
const TONES = {
  none: 'information', review: 'warning', merged: 'warning', deployed: 'danger', live: 'danger',
};
const verdict = (tone) => xcss({
  backgroundColor: `color.background.${tone}`,
  borderRadius: 'border.radius',
  padding: 'space.200',
});
const VERDICTS = { information: verdict('information'), warning: verdict('warning'), danger: verdict('danger') };

function HowFar({ code }) {
  const at = STEPS.findIndex((step) => step.stage === code.stage);
  return (
    <Stack space="space.075">
      <Text weight="bold">How far it got</Text>
      <Inline space="space.050" rowSpace="space.050" shouldWrap>
        {STEPS.map((step, i) => (
          <Lozenge key={step.label} appearance={i <= at ? 'removed' : 'default'} isBold={i === at}>
            {`${i <= at ? '●' : '○'} ${step.label}`}
          </Lozenge>
        ))}
      </Inline>
    </Stack>
  );
}

function IssueChange({ change, impact, actions }) {
  const tone = TONES[impact.code?.stage ?? 'none'] ?? 'information';
  return (
    <Stack space="space.200">
      <Box xcss={VERDICTS[tone]}>
        <Stack space="space.075">
          <Text size="small" weight="bold" color={`color.text.${tone}`}>THE DECISION BEHIND THIS TICKET CHANGED</Text>
          <Heading as="h2">{impact.decision.action}</Heading>
          <Text>{impact.decision.why}</Text>
        </Stack>
      </Box>
      <Diff before={change.before} after={change.after} />
      <Box>
        <Link href={change.pageUrl} openNewTab>{`Open ${change.pageTitle}`}</Link>
      </Box>
      {impact.code && <HowFar code={impact.code} />}
      {impact.evidence.length > 0 && (
        <Box xcss={note}>
          <Stack space="space.075">
            <Text weight="bold">Why Ripple flagged it</Text>
            {impact.evidence.map((line) => <Text key={line}>{line}</Text>)}
          </Stack>
        </Box>
      )}
      <Review change={change} impact={impact} actions={actions} />
      {impact.status !== 'dismissed' && <BlastRadius issueId={impact.id} pageId={change.pageId} code={impact.code} />}
    </Stack>
  );
}

/** The changed decisions behind one Jira issue, for its Ripple panel. */
export function IssueImpacts() {
  const actions = useChanges();
  const { changes, error } = actions;
  if (!changes && !error) return <Spinner label="Loading" />;
  return (
    <Stack space="space.400">
      {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}
      {changes?.length === 0 && <Text color="color.text.subtle">No changed decisions affect this issue.</Text>}
      {changes?.flatMap((change) => change.impacts.map((impact) => (
        <IssueChange key={`${change.id}-${impact.key}`} change={change} impact={impact} actions={actions} />
      )))}
    </Stack>
  );
}
