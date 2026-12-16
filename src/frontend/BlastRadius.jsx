import React, { useState } from 'react';
import {
  Box, Button, Heading, Inline, Link, LoadingButton, Lozenge, Stack, Text, useProductContext,
} from '@forge/react';
import { requestTeamworkGraph } from '@forge/bridge';
import { createBlastRadius } from '../core/blast.js';
import { withReported } from '../core/reach.js';

const radius = createBlastRadius({ query: requestTeamworkGraph });

function Section({ title, children }) {
  if (!children.length) return null;
  return (
    <Stack space="space.050">
      <Heading as="h5">{title}</Heading>
      {children}
    </Stack>
  );
}

const maybeLink = (url, label) => (url ? <Link href={url} openNewTab>{label}</Link> : <Text>{label}</Text>);

const STEPS = [
  { stage: 'none', label: 'Ticket' },
  { stage: 'review', label: 'Pull request' },
  { stage: 'merged', label: 'Merged' },
  { stage: 'deployed', label: 'Deployed' },
  { stage: 'live', label: 'Production' },
];
const TONE = { none: 'success', review: 'moved', closed: 'moved', merged: 'removed', deployed: 'removed', live: 'removed', unknown: 'default' };

/** The headline: how far the old decision travelled, and what to do about it. */
function Reach({ reach }) {
  const at = STEPS.findIndex((step) => step.stage === reach.stage);
  return (
    <Stack space="space.050" alignInline="start">
      <Heading as="h5">How far it got</Heading>
      <Lozenge appearance={TONE[reach.stage]} isBold>{reach.label}</Lozenge>
      {at >= 0 && (
        <Text size="small">{STEPS.map((step, i) => `${i <= at ? '●' : '○'} ${step.label}`).join('   ')}</Text>
      )}
      <Text>{reach.advice}</Text>
    </Stack>
  );
}

/** Asked for on demand, so opening a list of impacts costs no graph calls. */
export function BlastRadius({ issueId, pageId, code }) {
  const context = useProductContext();
  const [state, setState] = useState({ status: 'idle' });

  const load = async () => {
    setState({ status: 'loading' });
    try {
      setState({ status: 'done', result: await radius({ cloudId: context.cloudId, issueId, pageId }) });
    } catch (error) {
      setState({ status: 'error', message: error.message || 'Something went wrong' });
    }
  };

  if (!context || !issueId) return null;
  if (state.status !== 'done') {
    return (
      <Stack space="space.050" alignInline="start">
        <LoadingButton isLoading={state.status === 'loading'} onClick={load}>Show blast radius</LoadingButton>
        {state.status === 'error' && <Text>{state.message}</Text>}
      </Stack>
    );
  }

  const { linked, pulls, deployments, goals, people, incomplete, reach } = state.result;
  return (
    <Box padding="space.150" backgroundColor="color.background.neutral">
      <Stack space="space.150" alignInline="start">
        <Reach reach={withReported(reach, code)} />
        <Section title="Linked work">
          {linked.map((item) => (
            <Inline key={item.key} space="space.100" alignBlock="center" shouldWrap>
              {maybeLink(item.url, item.key)}
              <Text>{item.summary}</Text>
              {item.status && <Lozenge>{item.status}</Lozenge>}
            </Inline>
          ))}
        </Section>
        <Section title="Code">
          {pulls.map((pull, index) => (
            <Inline key={pull.url ?? index} space="space.100" alignBlock="center" shouldWrap>
              {maybeLink(pull.url, pull.title)}
              <Lozenge>{pull.status}</Lozenge>
            </Inline>
          ))}
        </Section>
        <Section title="Deployments">
          {deployments.map((deployment, index) => (
            <Inline key={deployment.url ?? index} space="space.100" alignBlock="center" shouldWrap>
              {maybeLink(deployment.url, [deployment.environment, deployment.name].filter(Boolean).join(' ') || 'Deployment')}
              <Lozenge>{deployment.state.replace(/_/g, ' ')}</Lozenge>
            </Inline>
          ))}
        </Section>
        <Section title="Goals">
          {goals.map((goal) => <Text key={goal.key || goal.name}>{[goal.key, goal.name].filter(Boolean).join(' ')}</Text>)}
        </Section>
        <Section title="Tell">
          {people.map((person) => <Text key={person.name}>{person.name}, worked on the decision page</Text>)}
        </Section>
        {incomplete.length > 0 && <Text>Could not check {incomplete.join(', ')} just now.</Text>}
        <Inline space="space.100" alignBlock="center">
          {incomplete.length > 0 && <Button onClick={load}>Try again</Button>}
          <Text size="small">From Atlassian Teamwork Graph</Text>
        </Inline>
      </Stack>
    </Box>
  );
}
