import React from 'react';
import ForgeReconciler, { Heading, Stack, Text } from '@forge/react';
import { ImpactList } from './ImpactList.jsx';

ForgeReconciler.render(
  <Stack space="space.200">
    <Heading as="h1">Ripple</Heading>
    <Text>Decisions that changed, and the open work that may still follow the old version.</Text>
    <ImpactList showIssue />
  </Stack>,
);
