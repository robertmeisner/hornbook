// A vendor-prefixed model ID, as a Pi step records it, gets the class of its bare ID (DH-2408).
import assert from 'node:assert/strict';
import test from 'node:test';
import { modelClassOf } from '../src/model-classes.mjs';

test('a vendor-prefixed ID takes the class of its bare ID, project table first', () => {
  assert.equal(modelClassOf('gpt-6.3-astra'), 'frontier');
  assert.equal(modelClassOf('openai/gpt-6.3-astra'), modelClassOf('gpt-6.3-astra'));
  assert.equal(modelClassOf('anthropic/claude-sonnet-5-5'), 'mid');
  assert.equal(modelClassOf('proxy/acme/house-model', { 'acme/house-model': 'mid', 'house-model': 'light' }), 'mid', 'only the first prefix is removed');
  assert.equal(modelClassOf('openai/gpt-6.3-astra', { 'gpt-6.3-astra': 'mid' }), 'mid', 'a project class for the bare ID applies');
  assert.equal(modelClassOf('acme/house-model', { 'house-model': 'light' }), 'light');
});

test('IDs the tables already know keep their class, and an unknown prefixed ID stays unknown', () => {
  assert.equal(modelClassOf('claude-haiku-5-5'), 'light');
  assert.equal(modelClassOf('openai/gpt-6.2-sol'), 'frontier');
  assert.equal(modelClassOf('openai/gpt-6.1-terra', { 'gpt-6.1-terra': 'mid' }), 'light', 'a shipped entry as given wins over a bare project entry');
  assert.equal(modelClassOf('openai/gpt-6.3-astra', { 'openai/gpt-6.3-astra': 'mid', 'gpt-6.3-astra': 'light' }), 'mid', 'the prefixed project entry wins');
  assert.equal(modelClassOf('openai/some-new-model'), 'unknown');
  assert.equal(modelClassOf('openai/'), 'unknown');
  assert.equal(modelClassOf('vendor/toString'), 'unknown');
});
