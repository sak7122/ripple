import React from 'react';
import { Box, Heading, Inline, Link, Lozenge, Stack, Text, xcss } from '@forge/react';
import { flowOf } from '../core/flow.js';

const STAGES = {
  review: { label: 'not merged', appearance: 'inprogress' },
  merged: { label: 'merged', appearance: 'moved' },
  deployed: { label: 'deployed', appearance: 'moved' },
  live: { label: 'in production', appearance: 'removed' },
};

export function stageLabel(code) {
  const stage = STAGES[code.stage] ?? STAGES.review;
  return code.stage === 'deployed' && code.environment ? { ...stage, label: `on ${code.environment}` } : stage;
}

const branch = xcss({ marginInlineStart: 'space.300' });

function Ticket({ impact }) {
  const stage = impact.code && stageLabel(impact.code);
  return (
    <Inline space="space.100" alignBlock="center" shouldWrap>
      <Link href={`/browse/${impact.key}`} openNewTab>{impact.key}</Link>
      <Text>{impact.summary}</Text>
      {stage && <Lozenge appearance={stage.appearance}>{stage.label}</Lozenge>}
      <Lozenge appearance="new" isBold>{impact.decision.action}</Lozenge>
    </Inline>
  );
}

function Component({ component, calls }) {
  return (
    <Box xcss={branch}>
      <Stack space="space.075">
        <Inline space="space.075" alignBlock="center">
          <Text>└─</Text>
          <Text weight="bold">{component.name}</Text>
          {calls && <Text>calls {calls}</Text>}
        </Inline>
        {component.impacts.map((impact) => (
          <Box key={impact.key} xcss={branch}><Ticket impact={impact} /></Box>
        ))}
        {component.callers?.map((caller) => (
          <Component key={caller.name} component={caller} calls={component.name} />
        ))}
      </Stack>
    </Box>
  );
}

/** One change, drawn along the architecture it travels through. */
export function Flow({ impacts }) {
  const { tree, unlinked } = flowOf(impacts);
  if (!tree.length) return null;
  return (
    <Box padding="space.150" backgroundColor="color.background.neutral">
      <Stack space="space.150">
        <Heading as="h4">How this change travels</Heading>
        {tree.map(({ tech, components }) => (
          <Stack key={tech} space="space.075" alignInline="start">
            <Lozenge appearance="removed" isBold>{tech}</Lozenge>
            {components.map((component) => <Component key={component.name} component={component} />)}
          </Stack>
        ))}
        {unlinked.length > 0 && (
          <Stack space="space.075">
            <Heading as="h5">Matched on wording, no code linked</Heading>
            {unlinked.map((impact) => <Ticket key={impact.key} impact={impact} />)}
          </Stack>
        )}
      </Stack>
    </Box>
  );
}
