import { getExternalApprovers } from '../utils/security-utils';

const review = (login: string, state: string, type = 'User') => ({ state, user: { login, type } });

describe('getExternalApprovers', () => {
  it('returns non-author users whose latest binding review is an approval', () => {
    const reviews = [
      review('alice', 'APPROVED'),
      review('bob', 'APPROVED'),
      review('bob', 'CHANGES_REQUESTED'),
      review('carol', 'CHANGES_REQUESTED'),
      review('carol', 'APPROVED'),
      review('dave', 'APPROVED'),
      review('dave', 'DISMISSED'),
    ];

    expect(getExternalApprovers(reviews, 'author')).toEqual(['alice', 'carol']);
  });

  it('keeps an approval when only comments follow it', () => {
    const reviews = [review('alice', 'APPROVED'), review('alice', 'COMMENTED')];

    expect(getExternalApprovers(reviews, 'author')).toEqual(['alice']);
  });

  it('ignores the author, bots and comment-only reviews', () => {
    const reviews = [
      review('author', 'APPROVED'),
      review('renovate', 'APPROVED', 'Bot'),
      review('copilot-pull-request-reviewer[bot]', 'APPROVED'),
      review('erin', 'COMMENTED'),
      { state: 'APPROVED', user: null },
    ];

    expect(getExternalApprovers(reviews, 'author')).toEqual([]);
  });
});
