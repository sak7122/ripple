import React, { useState } from 'react';
import ForgeReconciler, { Heading, Stack, Text } from '@forge/react';
import { ImpactList } from './ImpactList.jsx';
import { SampleData } from './SampleData.jsx';

function Overview() {
  const [refresh, setRefresh] = useState(0);
  return (
    <Stack space="space.200">
      <Heading as="h1">Ripple</Heading>
      <Text>Decisions that changed, and the open work that may still follow the old version.</Text>
      <SampleData onChanged={() => setRefresh((n) => n + 1)} />
      <ImpactList showIssue refresh={refresh} />
    </Stack>
  );
}

ForgeReconciler.render(<Overview />);
