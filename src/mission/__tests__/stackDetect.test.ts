// Written 2026-12-09. NOT RUN — not executed on Muse's machine
// (execution-risk constraint). Run on Sahon's machine.
//
// Covers Phase 2 stack detection: every stack, precedence between
// competing markers, the unknown case, and package.json handling.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { detectStack } from '../stackDetect';

function present(...names: string[]): ReadonlySet<string> {
    return new Set(names);
}

describe('detectStack — one stack per marker set', () => {
    test('composer.json + artisan is laravel', () => {
        const result = detectStack(present('composer.json', 'artisan', 'app'));
        assert.equal(result.stack, 'laravel');
        assert.deepEqual(result.evidence, ['composer.json', 'artisan']);
    });

    test('composer.json alone is php', () => {
        const result = detectStack(present('composer.json', 'index.php'));
        assert.equal(result.stack, 'php');
        assert.deepEqual(result.evidence, ['composer.json']);
    });

    test('package.json + next.config.js is next', () => {
        const result = detectStack(present('package.json', 'next.config.js'));
        assert.equal(result.stack, 'next');
        assert.deepEqual(result.evidence, ['package.json', 'next.config.js']);
    });

    test('package.json + next.config.mjs / next.config.ts is next', () => {
        assert.equal(detectStack(present('package.json', 'next.config.mjs')).stack, 'next');
        assert.equal(detectStack(present('package.json', 'next.config.ts')).stack, 'next');
    });

    test('package.json with a next dependency (no config) is next', () => {
        const pkg = JSON.stringify({ dependencies: { next: '14.0.0', react: '18.0.0' } });
        const result = detectStack(present('package.json'), pkg);
        assert.equal(result.stack, 'next');
        assert.deepEqual(result.evidence, ['package.json', '"next" dependency']);
    });

    test('next in devDependencies also counts', () => {
        const pkg = JSON.stringify({ devDependencies: { next: '14.0.0' } });
        assert.equal(detectStack(present('package.json'), pkg).stack, 'next');
    });

    test('package.json + tsconfig.json (no next) is typescript', () => {
        const pkg = JSON.stringify({ dependencies: { express: '4.0.0' } });
        const result = detectStack(present('package.json', 'tsconfig.json'), pkg);
        assert.equal(result.stack, 'typescript');
        assert.deepEqual(result.evidence, ['package.json', 'tsconfig.json']);
    });

    test('package.json alone is node', () => {
        const result = detectStack(present('package.json', 'server.js'));
        assert.equal(result.stack, 'node');
        assert.deepEqual(result.evidence, ['package.json']);
    });

    test('each python marker alone is python', () => {
        for (const marker of ['pyproject.toml', 'requirements.txt', 'setup.py', 'Pipfile']) {
            const result = detectStack(present(marker, 'main.py'));
            assert.equal(result.stack, 'python', marker);
            assert.deepEqual(result.evidence, [marker]);
        }
    });

    test('bare tsconfig.json without package.json is typescript', () => {
        const result = detectStack(present('tsconfig.json', 'src'));
        assert.equal(result.stack, 'typescript');
        assert.deepEqual(result.evidence, ['tsconfig.json']);
    });

    test('no markers is unknown with empty evidence', () => {
        const result = detectStack(present('README.md', 'notes.txt'));
        assert.equal(result.stack, 'unknown');
        assert.deepEqual(result.evidence, []);
    });

    test('empty workspace is unknown', () => {
        assert.equal(detectStack(present()).stack, 'unknown');
    });
});

describe('detectStack — precedence when markers compete', () => {
    test('laravel beats the JS family and python', () => {
        const result = detectStack(
            present('composer.json', 'artisan', 'package.json', 'next.config.js', 'requirements.txt')
        );
        assert.equal(result.stack, 'laravel');
    });

    test('php beats node and python', () => {
        const result = detectStack(present('composer.json', 'package.json', 'requirements.txt'));
        assert.equal(result.stack, 'php');
    });

    test('next beats typescript and python', () => {
        const pkg = JSON.stringify({ dependencies: { next: '14.0.0' } });
        const result = detectStack(
            present('package.json', 'tsconfig.json', 'requirements.txt'),
            pkg
        );
        assert.equal(result.stack, 'next');
    });

    test('node/typescript beats python', () => {
        assert.equal(
            detectStack(present('package.json', 'requirements.txt')).stack,
            'node'
        );
        assert.equal(
            detectStack(present('package.json', 'tsconfig.json', 'pyproject.toml')).stack,
            'typescript'
        );
    });

    test('python beats a bare tsconfig', () => {
        const result = detectStack(present('requirements.txt', 'tsconfig.json'));
        assert.equal(result.stack, 'python');
    });

    test('artisan without composer.json is not laravel', () => {
        assert.equal(detectStack(present('artisan')).stack, 'unknown');
    });

    test('next.config.js without package.json is not next', () => {
        assert.equal(detectStack(present('next.config.js')).stack, 'unknown');
    });
});

describe('detectStack — package.json text handling', () => {
    test('missing package.json text falls through to node', () => {
        assert.equal(detectStack(present('package.json'), null).stack, 'node');
        assert.equal(detectStack(present('package.json'), undefined).stack, 'node');
        assert.equal(detectStack(present('package.json'), '').stack, 'node');
    });

    test('package.json without a next dependency is not next', () => {
        const pkg = JSON.stringify({ dependencies: { 'next-auth': '4.0.0' } });
        assert.equal(detectStack(present('package.json'), pkg).stack, 'node');
    });

    test('malformed package.json still detects a next key, never throws', () => {
        const broken = '{ "dependencies": { "next": "14.0.0", }';
        assert.equal(detectStack(present('package.json'), broken).stack, 'next');
        assert.equal(detectStack(present('package.json'), 'not json at all').stack, 'node');
    });

    test('unnormalized entries (./ prefix, trailing slash) still match', () => {
        const result = detectStack(present('./composer.json', 'artisan'));
        assert.equal(result.stack, 'laravel');
    });
});
