import { test } from 'node:test';
import assert from 'node:assert/strict';
import { missingTargets } from '../src/core/targets.js';

const space = { label: 'Team (T)', value: '1' };
const project = { label: 'Work (W)', value: 'W' };

test('says nothing when there is a space and a project to pick', () => {
  assert.equal(missingTargets({ spaces: [space], projects: [project] }), null);
});

test('asks for a Confluence space when the site has none', () => {
  assert.equal(
    missingTargets({ spaces: [], projects: [project] }),
    'This site has no Confluence space you can use yet. Create a space in Confluence, then open this again.',
  );
});

test('asks for a Jira project when the site has none', () => {
  assert.equal(
    missingTargets({ spaces: [space], projects: [] }),
    'This site has no Jira project you can use yet. Create a project in Jira, then open this again.',
  );
});

test('asks for both on a brand new site', () => {
  assert.equal(
    missingTargets({ spaces: [], projects: [] }),
    'This site has no Confluence space or Jira project you can use yet. Create one of each, then open this again.',
  );
});
