import React, { useState } from 'react';
import {
  Button, Heading, Inline, Label, Link, SectionMessage, Select, Spinner, Stack, Text,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { missingTargets } from '../core/targets.js';

/**
 * Lets someone see Ripple work without writing their own decision first:
 * make a decision page and the issues built on it, then change the decision.
 */
export function SampleData({ onChanged }) {
  const [step, setStep] = useState('closed');
  const [targets, setTargets] = useState(null);
  const [space, setSpace] = useState(null);
  const [project, setProject] = useState(null);
  const [sample, setSample] = useState(null);
  const [result, setResult] = useState(null);
  const [note, setNote] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const run = async (work) => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      await work();
    } catch (e) {
      setError(e.message || 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  const open = () => run(async () => {
    setStep('pick');
    const found = await invoke('sampleTargets');
    const spaces = found.spaces.map((s) => ({ label: `${s.name} (${s.key})`, value: s.id }));
    const projects = found.projects.map((p) => ({ label: `${p.name} (${p.key})`, value: p.key }));
    setTargets({ spaces, projects });
    setSpace(spaces[0] ?? null);
    setProject(projects[0] ?? null);
  });

  const load = () => run(async () => {
    setSample(await invoke('loadSample', { spaceId: space.value, projectKey: project.value }));
    setResult(null);
    setStep('loaded');
  });

  const change = () => run(async () => {
    const outcome = await invoke('changeSample', { pageId: sample.pageId });
    if (!outcome.ready) {
      setNote('Jira is still indexing the new issues. Try again in a few seconds.');
      return;
    }
    setResult(outcome);
    setStep('changed');
    onChanged();
  });

  if (step === 'closed') {
    return (
      <Inline space="space.100" alignBlock="center">
        <Text>New to Ripple? Try it on sample data first.</Text>
        <Button onClick={open}>Try with sample data</Button>
      </Inline>
    );
  }

  return (
    <SectionMessage appearance="discovery">
      <Stack space="space.150">
        <Heading as="h3">Sample data</Heading>
        {error && <Text>{error}</Text>}
        {note && <Text>{note}</Text>}

        {step === 'pick' && !targets && <Spinner label="Loading spaces and projects" />}
        {step === 'pick' && targets && (
          <Stack space="space.100">
            <Text>
              {missingTargets(targets)
                ?? 'A company runs its EU community forum on Discourse and keeps what members upload in the US. It has to move it. Ripple will make the decision page in the space you pick and eight tickets in the project you pick, as you. The tickets are made up. The code they point at is real Discourse code, read from GitHub. You can delete them afterwards.'}
            </Text>
            <Label labelFor="ripple-sample-space">Confluence space</Label>
            <Select inputId="ripple-sample-space" options={targets.spaces} value={space} onChange={setSpace} />
            <Label labelFor="ripple-sample-project">Jira project</Label>
            <Select inputId="ripple-sample-project" options={targets.projects} value={project} onChange={setProject} />
            <Inline space="space.100">
              <Button appearance="primary" isDisabled={busy || !space || !project} onClick={load}>
                Create sample data
              </Button>
              <Button appearance="subtle" isDisabled={busy} onClick={() => setStep('closed')}>Cancel</Button>
            </Inline>
          </Stack>
        )}

        {step === 'loaded' && (
          <Stack space="space.100">
            <Text>The decision page says: {sample.decision}</Text>
            <Link href={sample.pageUrl} openNewTab>{sample.title}</Link>
            <Text>
              Made tickets {sample.issueKeys.join(', ')}, from several teams. Some come with sample code data, as if a
              CI pipeline had reported on them: in an open pull request, merged, on staging and in production.
            </Text>
            <Text>Now legal rules that the data has to stay in the EU. Change the decision here, or edit the page yourself.</Text>
            <Inline space="space.100">
              <Button appearance="primary" isDisabled={busy} onClick={change}>Change the decision</Button>
            </Inline>
          </Stack>
        )}

        {step === 'changed' && (
          <Stack space="space.100">
            <Text>The decision now says: {result.decision}</Text>
            <Text>
              {result.found.length
                ? `Ripple flagged ${result.found.join(', ')}. Review them below, or open one in Jira and look under Apps > Ripple.`
                : 'Ripple is still recording the change. It will show below in a few seconds.'}
            </Text>
            <Inline space="space.100">
              <Button isDisabled={busy} onClick={onChanged}>Refresh the list</Button>
              <Button appearance="subtle" onClick={() => setStep('closed')}>Close</Button>
            </Inline>
          </Stack>
        )}
      </Stack>
    </SectionMessage>
  );
}
