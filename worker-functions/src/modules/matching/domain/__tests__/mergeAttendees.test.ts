import { mergeAttendees } from '../mergeAttendees';

const stay = { email: 'Stay@Example.test', responseStatus: 'accepted', comment: 'ok', unknownField: 1 };
const leave = { email: 'leave@example.test', responseStatus: 'declined' };

describe('mergeAttendees', () => {
  it('keeps the whole record of who stays, adds { email } only, drops the rest', () => {
    const { attendees, changed } = mergeAttendees([stay, leave], [' stay@example.TEST ', 'new@example.test']);
    expect(attendees).toEqual([stay, { email: 'new@example.test' }]);
    expect(changed).toBe(true);
  });

  it('same set (case, spaces, order, duplicates) is not a change', () => {
    expect(mergeAttendees([stay, leave], ['LEAVE@example.test', 'stay@example.test', ' Stay@example.test']).changed).toBe(false);
    expect(mergeAttendees([], []).changed).toBe(false);
  });

  it('duplicate desired e-mails collapse to one; blanks are ignored', () => {
    expect(mergeAttendees([], ['a@example.test', 'A@example.test ', '  ']).attendees).toHaveLength(1);
  });

  it('removing only, or swapping one for another, is a change', () => {
    expect(mergeAttendees([stay, leave], ['stay@example.test']).changed).toBe(true);
    expect(mergeAttendees([stay], ['other@example.test']).changed).toBe(true);
  });
});
