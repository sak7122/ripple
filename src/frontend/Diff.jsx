import React from 'react';
import { Box, Stack, Text, xcss } from '@forge/react';
import { wordDiff } from '../core/view.js';

const side = (background) => xcss({
  backgroundColor: background,
  borderRadius: 'border.radius',
  paddingBlock: 'space.100',
  paddingInline: 'space.150',
});
const WAS = side('color.background.danger');
const NOW = side('color.background.success');

const joined = (runs, render) =>
  runs.map((run, i) => (
    <Text key={i} as="span">
      {i > 0 ? ' ' : ''}
      {run.changed ? render(run.text) : run.text}
    </Text>
  ));

/** The old and new wording of a decision, with the words that changed picked out. */
export function Diff({ before, after }) {
  const diff = wordDiff(before, after);
  return (
    <Stack space="space.075">
      <Box xcss={WAS}>
        <Text size="small" weight="bold" color="color.text.danger">WAS</Text>
        <Text>
          {joined(diff.before, (text) => <Text as="strike" weight="bold" color="color.text.danger">{text}</Text>)}
        </Text>
      </Box>
      <Box xcss={NOW}>
        <Text size="small" weight="bold" color="color.text.success">NOW</Text>
        <Text>
          {after
            ? joined(diff.after, (text) => <Text as="span" weight="bold" color="color.text.success">{text}</Text>)
            : 'The decision was removed.'}
        </Text>
      </Box>
    </Stack>
  );
}
