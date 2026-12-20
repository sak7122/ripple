import React, { useState } from 'react';
import ForgeReconciler, { Box, Heading, Inline, Stack, Text, xcss } from '@forge/react';
import { countsOf } from '../core/view.js';
import { Hero } from './Hero.jsx';
import { ImpactList, useChanges } from './ImpactList.jsx';
import { SampleData } from './SampleData.jsx';
import { WhatIf } from './WhatIf.jsx';

const tile = (background) => xcss({
  backgroundColor: background,
  borderRadius: 'border.radius',
  paddingBlock: 'space.150',
  paddingInline: 'space.200',
  minWidth: '180px',
});

const TILES = [
  { key: 'flagged', label: 'tickets flagged', style: tile('color.background.neutral'), color: 'color.text' },
  { key: 'live', label: 'already in production', style: tile('color.background.danger'), color: 'color.text.danger' },
  { key: 'unmerged', label: 'not merged yet', style: tile('color.background.warning'), color: 'color.text.warning' },
  { key: 'review', label: 'waiting for your review', style: tile('color.background.information'), color: 'color.text.information' },
];

function Counters({ counts }) {
  return (
    <Inline space="space.150" rowSpace="space.150" shouldWrap grow="fill">
      {TILES.map(({ key, label, style, color }) => (
        <Box key={key} xcss={style}>
          <Stack>
            <Text size="32px" weight="bold" color={color}>{String(counts[key])}</Text>
            <Text size="small" color={color}>{label}</Text>
          </Stack>
        </Box>
      ))}
    </Inline>
  );
}

function Overview() {
  const [refresh, setRefresh] = useState(0);
  const actions = useChanges(refresh);
  return (
    <Stack space="space.250">
      <Hero changes={actions.changes} />
      <Stack space="space.075">
        <Heading as="h1">Ripple</Heading>
        <Text color="color.text.subtle">Decisions that changed, and the work that may still follow the old version.</Text>
      </Stack>
      {actions.changes?.length > 0 && <Counters counts={countsOf(actions.changes)} />}
      <SampleData onChanged={() => setRefresh((n) => n + 1)} />
      <WhatIf />
      <ImpactList actions={actions} />
    </Stack>
  );
}

ForgeReconciler.render(<Overview />);
