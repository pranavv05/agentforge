import { describe, expect, it } from 'vitest';
import { TEAM_ROLES, isTeamRole, requiredApprovalsFromEnv, roleAllows } from '../src/index.ts';

describe('team roles', () => {
  it('gives each role exactly the powers its name promises', () => {
    const table = Object.fromEntries(
      TEAM_ROLES.map((role) => [
        role,
        (['read', 'write', 'approve', 'manage_team'] as const).filter((p) => roleAllows(role, p)),
      ]),
    );
    expect(table).toEqual({
      owner: ['read', 'write', 'approve', 'manage_team'],
      reviewer: ['read', 'write', 'approve'],
      viewer: ['read'],
    });
  });

  it('recognises only the three roles', () => {
    expect(isTeamRole('owner')).toBe(true);
    expect(isTeamRole('Tech Lead')).toBe(false);
    expect(isTeamRole(undefined)).toBe(false);
  });
});

describe('requiredApprovalsFromEnv', () => {
  it('defaults to one and reads a whole number from 1 to 5', () => {
    expect(requiredApprovalsFromEnv({})).toBe(1);
    expect(requiredApprovalsFromEnv({ SDD_REQUIRED_APPROVALS: ' 2 ' })).toBe(2);
  });

  it('refuses anything else loudly rather than guessing', () => {
    for (const bad of ['0', '6', '1.5', 'two']) {
      expect(() => requiredApprovalsFromEnv({ SDD_REQUIRED_APPROVALS: bad })).toThrow(
        /SDD_REQUIRED_APPROVALS/,
      );
    }
  });
});
