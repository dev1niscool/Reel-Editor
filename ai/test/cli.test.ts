import { describe, it, expect } from 'vitest';
import { toolSchemas } from '../src';
import { extractJson, parseProtocolReply, renderConversation } from '../src/providers/cli';

describe('CLI JSON protocol', () => {
  it('extracts JSON from fenced / chatty replies', () => {
    expect(extractJson('Sure!\n```json\n{"a":{"b":"}"}}\n```')).toEqual({ a: { b: '}' } });
    expect(extractJson('no json')).toBeNull();
  });
  it('parses tool calls', () => {
    const r = parseProtocolReply('{"thought":"cut","tool_calls":[{"name":"set_cut","arguments":{"keep":[]}},{"name":"finish","arguments":{"summary_for_user":"x"}}]}');
    expect(r.toolCalls.map((c) => c.name)).toEqual(['set_cut', 'finish']);
    expect(r.text).toBe('cut');
    expect(parseProtocolReply('{"progress":"Cut the opening","tool_calls":[{"name":"get_project"}]}').text).toBe('Cut the opening');
    expect(parseProtocolReply('hello').toolCalls).toEqual([]);
  });
  it('renders the conversation with the tool catalog; ignores all images', () => {
    const img = { type: 'image' as const, mime: 'image/png', base64: 'private_bytes' };
    const { text } = renderConversation({
      system: 'SYS', tools: toolSchemas(['set_cut', 'finish']),
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'TASK' }] },
        { role: 'assistant', text: '', toolCalls: [{ id: '1', name: 'frame_timings', args: {} }] },
        { role: 'tool', results: [{ callId: '1', name: 'frame_timings', content: 'old', images: [img] }] },
        { role: 'assistant', text: '', toolCalls: [{ id: '2', name: 'frame_timings', args: {} }] },
        { role: 'tool', results: [{ callId: '2', name: 'frame_timings', content: 'new', images: [img, img] }] },
      ],
    });
    expect(text).toMatch(/SYS/); expect(text).toMatch(/- set_cut:/); expect(text).toMatch(/TASK/);
    expect(text).toContain('new');
    expect(text).not.toMatch(/private_bytes|image.*attached/);
  });
});
