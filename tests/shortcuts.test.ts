import { test } from 'node:test';
import assert from 'node:assert/strict';
import { comboFromEvent, DEFAULT_SHORTCUTS, formatCombo, globalBindings, migrateShortcuts, shortcutError, Shortcuts, shortcutWarning } from '../src/shortcuts.ts';
import { migrateState } from '../src/state.ts';

const press = (key: string, keyCode: number, mods: Partial<Record<'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey', boolean>> = {}) =>
  comboFromEvent({ key, keyCode, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });

test('lecture des touches, y compris sur un clavier français', () => {
  assert.equal(press('f', 70), 'F');
  assert.equal(press(' ', 32), 'Space');
  assert.equal(press('€', 69, { ctrlKey: true, altKey: true }), 'Ctrl+Alt+E');
  assert.equal(press('&', 49), '1');
  assert.equal(press('F8', 119, { shiftKey: true }), 'Shift+F8');
  assert.equal(press('Control', 17, { ctrlKey: true }), null);
  assert.equal(press('Enter', 13), null);
  assert.equal(formatCombo('Ctrl+Shift+Space'), 'Ctrl + Maj + Espace');
});

test('combinaisons refusées : déjà prises, ou trop courantes pour être retirées aux autres applications', () => {
  const D = DEFAULT_SHORTCUTS;
  assert.match(shortcutError(D, 'start-focus', 'local', 'J')!, /Terminer/);
  assert.equal(shortcutError(D, 'start-focus', 'local', 'F'), null, 'inchangé');
  assert.match(shortcutError(D, 'start-focus', 'local', 'Ctrl+Alt+P')!, /Démarrer/, 'dans la fenêtre et partout');
  for (const combo of ['C', 'Ctrl+C', 'Shift+A']) assert.ok(shortcutError(D, 'start-focus', 'global', combo), combo);
  for (const combo of ['F9', 'Ctrl+Shift+K', 'Shift+Super+K']) assert.equal(shortcutError(D, 'start-focus', 'global', combo), null, combo);
  assert.ok(shortcutWarning('global', 'Ctrl+Alt+E'));
  assert.equal(shortcutWarning('global', 'Ctrl+Alt+P'), null);
});

test('les raccourcis d’origine sont valides et sans doublon', () => {
  assert.deepEqual(migrateShortcuts(undefined), DEFAULT_SHORTCUTS);
  assert.equal(globalBindings(DEFAULT_SHORTCUTS).length, 5);
});

test('raccourcis enregistrés : choix et retraits conservés, valeurs incorrectes remplacées', () => {
  const custom: Shortcuts = { ...DEFAULT_SHORTCUTS, 'start-focus': { local: 'Ctrl+K', global: null } };
  const reloaded = migrateState(JSON.parse(JSON.stringify({ version: 2, settings: { shortcuts: custom } })));
  assert.deepEqual(reloaded.settings.shortcuts, custom);
  const fixed = migrateShortcuts({ 'start-focus': { local: 'Entrée', global: 'Ctrl+C' }, 'toggle-meeting': { local: 'S' } });
  assert.deepEqual(fixed['start-focus'], DEFAULT_SHORTCUTS['start-focus']);
  assert.equal(fixed['toggle-meeting'].local, 'S');
  assert.equal(fixed['skip-phase'].local, null, 'touche d’origine déjà prise');
});
