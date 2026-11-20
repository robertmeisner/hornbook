import test from 'node:test';
import { tierReuse } from './integrate-tier-reuse-helper.mjs';

test('tiered fast lane runs host checks for quick evidence', () => tierReuse('quick'));
