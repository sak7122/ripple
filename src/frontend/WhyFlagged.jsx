import React, { useEffect, useState } from 'react';
import { Box, Button, CodeBlock, Inline, Link, Lozenge, Spinner, Stack, Text, xcss } from '@forge/react';
import { invoke } from '@forge/bridge';
import { evidenceRows, snippetView } from '../core/why.js';

const note = xcss({
  backgroundColor: 'color.background.neutral',
  borderRadius: 'border.radius',
  padding: 'space.150',
});

/** One or two plain sentences from a language model on the lines above, only when asked for. Nothing is kept. */
function Explain({ change, impact }) {
  const [state, setState] = useState({ status: 'idle' });
  const ask = () => {
    setState({ status: 'loading' });
    invoke('explainCode', { changeId: change.id, issueKey: impact.key })
      .then((result) => setState(result.answer ? { status: 'done', answer: result.answer } : { status: 'unavailable' }))
      .catch(() => setState({ status: 'unavailable' }));
  };
  if (state.status === 'loading') return <Spinner label="Asking Claude" />;
  if (state.status === 'done') {
    return (
      <Stack space="space.050">
        <Text weight="bold" size="small" color="color.text.subtle">In plain English</Text>
        <Text>{state.answer}</Text>
        <Text size="small" color="color.text.subtle">Written by Claude on Atlassian's Forge LLMs from the lines above. Check it against them.</Text>
      </Stack>
    );
  }
  return (
    <Stack space="space.050">
      <Inline><Button appearance="subtle" onClick={ask}>Explain in plain English</Button></Inline>
      {state.status === 'unavailable' && <Text size="small" color="color.text.subtle">An explanation is not available right now. The lines above still show where to look.</Text>}
    </Stack>
  );
}

/** The code behind a flag, read from the code host when this opens. Nothing is kept. */
function Snippets({ change, impact }) {
  const [state, setState] = useState({ status: 'loading' });
  useEffect(() => {
    let current = true;
    invoke('codeFor', { changeId: change.id, issueKey: impact.key })
      .then(({ snippets }) => current && setState({ status: 'ready', snippets }))
      .catch(() => current && setState({ status: 'failed' }));
    return () => { current = false; };
  }, [change.id, impact.key]);

  if (state.status === 'loading') return <Spinner label="Reading the code" />;
  if (state.status === 'failed') return <Text color="color.text.subtle">The code could not be loaded just now.</Text>;
  return (
    <Stack space="space.150">
      {state.snippets.map((snippet) => {
        const view = snippetView(snippet);
        return (
          <Stack key={`${snippet.path}@${snippet.commit}`} space="space.075">
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Text weight="bold">{view.title}</Text>
              {view.url && <Link href={view.url} openNewTab>{view.linkLabel}</Link>}
            </Inline>
            {view.text !== undefined && (
              <CodeBlock text={view.text} language={view.language} highlight={view.highlight} showLineNumbers={false} shouldWrapLongLines />
            )}
            {view.note && <Text size="small" color="color.text.subtle">{view.note}</Text>}
          </Stack>
        );
      })}
      {state.snippets.some((snippet) => !snippet.unavailable) && <Explain change={change} impact={impact} />}
    </Stack>
  );
}

function Chain({ code }) {
  return (
    <Stack space="space.050">
      <Inline space="space.050" alignBlock="center" shouldWrap>
        {code.path.flatMap((name, i) => [
          i > 0 && <Text key={`to-${name}`} color="color.text.subtle">→</Text>,
          <Lozenge key={name} appearance={i === code.path.length - 1 ? 'removed' : 'default'}>{name}</Lozenge>,
        ])}
      </Inline>
      <Text size="small" color="color.text.subtle">
        {code.kind === 'direct'
          ? `This work changed code that uses "${code.tech}", the thing the decision drops.`
          : `This work changed code that calls a component that uses "${code.tech}".`}
      </Text>
    </Stack>
  );
}

/** Why a ticket was flagged: what Ripple saw in the ticket and in the code, with the lines themselves. */
export function WhyFlagged({ change, impact }) {
  const rows = evidenceRows(impact.evidence).filter((row) => !(impact.code && row.label === 'In the code'));
  // The sentence ends with the code chain, which is drawn below as boxes.
  const summary = impact.decision?.why?.replace(` ${impact.code?.path?.join(' → ')}`, '');
  const hasLines = Boolean(impact.code?.source && impact.code?.spots?.length);
  return (
    <Box xcss={note}>
      <Stack space="space.150">
        <Text weight="bold">Why Ripple flagged it</Text>
        {summary && <Text>{summary}</Text>}
        {impact.code && <Chain code={impact.code} />}
        {hasLines && <Snippets change={change} impact={impact} />}
        {rows.length > 0 && (
          <Stack space="space.075">
            {rows.map((row) => (
              <Stack key={`${row.label}${row.text}`} space="space.025">
                <Text weight="bold" size="small" color="color.text.subtle">{row.label}</Text>
                <Text>{row.text}</Text>
              </Stack>
            ))}
          </Stack>
        )}
      </Stack>
    </Box>
  );
}
