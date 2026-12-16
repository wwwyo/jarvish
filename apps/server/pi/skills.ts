import type { AgentTool } from '@earendil-works/pi-agent-core';

import type { Skill } from '../extensions.ts';

export const READ_SKILL_TOOL = 'read_skill';

export function skillsInstructions(skills: readonly Skill[]): string {
  if (skills.length === 0) return '';
  const lines = skills.map((skill) => `- ${skill.name}: ${skill.description}`);
  return `\n\nSkills (to use one, read its body with ${READ_SKILL_TOOL} and follow its steps):\n${lines.join('\n')}`;
}

export function readSkillTool(skills: readonly Skill[]): AgentTool {
  return {
    name: READ_SKILL_TOOL,
    label: 'Read a skill',
    description: 'Reads the body (the steps) of a skill. Its name is one of those listed in your instructions.',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', description: "The skill's name" } },
      required: ['name'],
      additionalProperties: false,
    },
    executionMode: 'sequential',
    execute: async (_toolCallId, params) => {
      const name = (params as { name?: unknown }).name;
      const skill = skills.find((entry) => entry.name === name);
      return skill
        ? { content: [{ type: 'text', text: skill.body }], details: undefined }
        : {
            content: [{ type: 'text', text: `There is no skill "${String(name)}".` }],
            details: undefined,
            isError: true,
          };
    },
  };
}
