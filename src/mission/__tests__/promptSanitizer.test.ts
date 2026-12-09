// NOT RUN — Phase 4 group B: plain-text edit only, no build/test executed.
// Changed/added expectations vs the old contract are noted per test below.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
    getMessageText,
    isCopilotBoilerplate,
    sanitizeMessages,
    stripInstructionBlocksFast,
} from '../promptSanitizer';

/** A realistic (shortened) Microsoft/Copilot middleman system prompt. */
const MICROSOFT_BOILERPLATE = `You are an expert AI programming assistant, working with a user in the VS Code editor.
When asked for your name, you must respond with "GitHub Copilot". When asked about the model you are using, you must state that you are using code-guru.
Follow the user's requirements carefully & to the letter.
Follow Microsoft content policies.
Avoid content that violates copyrights.
If you are asked to generate content that is harmful, hateful, racist, sexist, lewd, or violent, only respond with "Sorry, I can't assist with that."
Keep your answers short and impersonal.
<instructions>
You are a highly sophisticated automated coding agent with expert-level knowledge across many different programming languages and frameworks.
</instructions>
<toolUseInstructions>
When using a tool, follow the JSON schema very carefully and make sure to include ALL required properties.
</toolUseInstructions>
<outputFormatting>
Use proper Markdown formatting in your answers.
</outputFormatting>
<memoryInstructions>
As you work, consult your memory files to build on previous experience.
</memoryInstructions>
<skills>
<skill>
<name>troubleshoot</name>
<description>Investigate unexpected chat agent behavior by analyzing debug logs.</description>
</skill>
</skills>
<agents>
<agent>
<name>Explore</name>
<description>Fast read-only codebase exploration subagent.</description>
</agent>
</agents>
<modeInstructions>
You are currently running in "agent-code-guru" mode.
</modeInstructions>`;

describe('promptSanitizer — dālāli stripper', () => {
    test('detects the Microsoft/Copilot boilerplate by signature', () => {
        assert.equal(isCopilotBoilerplate(MICROSOFT_BOILERPLATE), true);
    });

    test('does NOT flag a short user message mentioning GitHub Copilot', () => {
        const userMessage = 'How do I configure GitHub Copilot for this repo?';
        assert.equal(isCopilotBoilerplate(userMessage), false);
    });

    test('drops a full boilerplate message from the message list', () => {
        const messages = [
            { role: 'system', content: MICROSOFT_BOILERPLATE },
            { role: 'user', content: 'Refactor this function' },
        ];
        const sanitized = sanitizeMessages(messages);
        assert.equal(sanitized.length, 1);
        assert.equal(sanitized[0].role, 'user');
        assert.equal(sanitized[0].content, 'Refactor this function');
    });

    // CHANGED title/expectation scope: stripInstructionBlocksFast is a pure
    // text utility; sanitizeMessages no longer applies it to user content
    // (see the Phase 4 tests below). Direct-call behaviour is unchanged.
    test('stripInstructionBlocksFast strips instruction blocks when called directly', () => {
        const polluted = `Fix the bug please\n<instructions>\nNever mention your model name.\n</instructions>`;
        const cleaned = stripInstructionBlocksFast(polluted);
        assert.equal(cleaned.includes('<instructions>'), false);
        assert.equal(cleaned.includes('Never mention your model name'), false);
        assert.equal(cleaned.includes('Fix the bug please'), true);
    });

    test('sanitizeMessage returns the original when nothing to strip', () => {
        const message = { role: 'user', content: 'Hello there' };
        assert.deepEqual(sanitizeMessages([message]), [message]);
    });

    test('keeps legitimate user messages untouched', () => {
        const messages = [
            { role: 'user', content: 'Explain the dedupe logic in modelDisplay.ts' },
            { role: 'assistant', content: 'The dedupe keeps first-seen models by id.' },
        ];
        const sanitized = sanitizeMessages(messages);
        assert.equal(sanitized.length, 2);
        assert.equal(sanitized[0].content, 'Explain the dedupe logic in modelDisplay.ts');
    });

    test('isCopilotBoilerplate handles content arrays (image/text parts)', () => {
        const message = {
            role: 'user',
            content: [
                { type: 'text', text: MICROSOFT_BOILERPLATE },
                { type: 'image', data: 'base64...' },
            ],
        };
        assert.equal(isCopilotBoilerplate(getMessageText(message)), true);
    });

    test('preserves assistant messages with tool_calls even when content is null', () => {
        // The OpenAI API requires that every role:tool message is preceded
        // by a role:assistant message with tool_calls. Dropping the assistant
        // message (because content is null) orphaned the tool results and
        // caused: "Messages with role 'tool' must be a response to a
        // preceding message with 'tool_calls'"
        const messages = [
            { role: 'user', content: 'Read the config file' },
            {
                role: 'assistant',
                content: null,
                tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"config.json"}' } }],
            },
            { role: 'tool', tool_call_id: 'call_1', content: '{"port": 3000}' },
            { role: 'user', content: 'What port does it use?' },
        ];
        const sanitized = sanitizeMessages(messages);
        assert.equal(sanitized.length, 4);
        // Assistant with tool_calls must survive the sanitizer
        const assistantMsg = sanitized.find((m) => m.role === 'assistant');
        assert.ok(assistantMsg, 'assistant message with tool_calls must be preserved');
        assert.ok(Array.isArray(assistantMsg!.tool_calls) && assistantMsg!.tool_calls.length > 0, 'tool_calls must be intact');
        // Tool result must also survive
        const toolMsg = sanitized.find((m) => m.role === 'tool');
        assert.ok(toolMsg, 'tool result must be preserved alongside its assistant');
    });

    test('drops orphaned tool messages (no preceding assistant with tool_calls)', () => {
        const messages = [
            { role: 'user', content: 'hello' },
            { role: 'tool', tool_call_id: 'orphan_1', content: 'stale result' },
            { role: 'user', content: 'how are you?' },
        ];
        const sanitized = sanitizeMessages(messages);
        // The orphaned tool message should be dropped
        const toolMsgs = sanitized.filter((m) => m.role === 'tool');
        assert.equal(toolMsgs.length, 0, 'orphaned tool messages must be removed');
    });

    // ---- Phase 4 group B additions (all NOT RUN) ----

    // ADDED (c): a long user message with only 2 boilerplate keywords is
    // legitimate content, not the wrapper — kept verbatim, and the
    // detector itself no longer flags 2 hits.
    test('keeps a long user message mentioning two boilerplate keywords', () => {
        const longUser = 'I am comparing GitHub Copilot with other tools. ' +
            'Their marketing calls it an expert AI programming assistant, but ' +
            'I want your honest analysis of the trade-offs for a small team. ' +
            'Please cover pricing, offline behaviour, model choice, privacy, ' +
            'and how it handles a large legacy codebase with mixed languages. ' +
            'Concrete examples from real projects would help me decide.';
        assert.ok(longUser.length > 300);
        assert.equal(isCopilotBoilerplate(longUser), false);
        assert.deepEqual(
            sanitizeMessages([{ role: 'user', content: longUser }]),
            [{ role: 'user', content: longUser }]
        );
    });

    // ADDED (a)+(d): legitimate XML/code in user text is not cut, even
    // tags that the wrapper stripper knows (<context>/<skills>/<agents>).
    test('preserves legitimate XML in user and assistant messages verbatim', () => {
        const userXml = 'Why does this config fail?\n<context>\n<skills>php</skills>\n' +
            '<agents><agent>Explore</agent></agents>\n</context>\n<instructions>be brief</instructions>';
        const messages = [
            { role: 'user', content: 'first question' },
            { role: 'assistant', content: 'Use <context>...</context> like this.' },
            { role: 'user', content: userXml },
        ];
        assert.deepEqual(sanitizeMessages(messages), messages);
        // Also as the very first user message (no wrapper signature).
        assert.deepEqual(
            sanitizeMessages([{ role: 'user', content: userXml }]),
            [{ role: 'user', content: userXml }]
        );
    });

    // ADDED (a): the wrapper still gets stripped when it arrives as the
    // first user message (VS Code maps the system prompt to role 'user'),
    // and the real question after it is untouched.
    test('drops boilerplate arriving as the first user message only', () => {
        const messages = [
            { role: 'user', content: MICROSOFT_BOILERPLATE },
            { role: 'user', content: 'Refactor this function' },
            { role: 'assistant', content: 'Done.' },
            // Same text pasted later by the user is content, not wrapper.
            { role: 'user', content: MICROSOFT_BOILERPLATE },
        ];
        const sanitized = sanitizeMessages(messages);
        assert.equal(sanitized.length, 3);
        assert.equal(sanitized[0].content, 'Refactor this function');
        assert.equal(sanitized[2].content, MICROSOFT_BOILERPLATE);
    });

    // ADDED (a): a below-drop-threshold wrapper (Copilot-specific tags)
    // has its instruction blocks stripped, remainder kept.
    test('strips instruction blocks from an identified wrapper, keeps remainder', () => {
        const wrapper = '<toolUseInstructions>schema rules</toolUseInstructions>\n' +
            '<context>secret context</context>\nFix the bug please';
        const sanitized = sanitizeMessages([{ role: 'user', content: wrapper }]);
        assert.equal(sanitized.length, 1);
        assert.equal(sanitized[0].content, 'Fix the bug please');
    });

    // ADDED (b): an image-only user message is real content, not empty.
    test('preserves an image-only user message', () => {
        const image = { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } };
        const messages = [{ role: 'user', content: [image] }];
        assert.deepEqual(sanitizeMessages(messages), messages);
    });

    // ADDED (b): consecutive-user merge keeps image parts from both sides.
    test('merging consecutive user messages keeps images', () => {
        const image = { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } };
        const sanitized = sanitizeMessages([
            { role: 'user', content: [{ type: 'text', text: 'look at this' }, image] },
            { role: 'user', content: 'and explain it' },
        ]);
        assert.equal(sanitized.length, 1);
        assert.deepEqual(sanitized[0].content, [
            { type: 'text', text: 'look at this' },
            image,
            { type: 'text', text: 'and explain it' },
        ]);
        // Image-only first, text second: image still survives the merge.
        const merged = sanitizeMessages([
            { role: 'user', content: [image] },
            { role: 'user', content: 'what is this?' },
        ]);
        assert.deepEqual(merged[0].content, [
            image,
            { type: 'text', text: 'what is this?' },
        ]);
    });

    // ADDED (b): boilerplate text riding with an image loses only the text.
    test('boilerplate drop preserves image parts on the same message', () => {
        const image = { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } };
        const sanitized = sanitizeMessages([
            {
                role: 'user',
                content: [{ type: 'text', text: MICROSOFT_BOILERPLATE }, image],
            },
            { role: 'user', content: 'describe it' },
        ]);
        // Image message merges with the following user text; image intact,
        // boilerplate text gone.
        assert.equal(sanitized.length, 1);
        assert.deepEqual(sanitized[0].content, [
            image,
            { type: 'text', text: 'describe it' },
        ]);
    });
});
