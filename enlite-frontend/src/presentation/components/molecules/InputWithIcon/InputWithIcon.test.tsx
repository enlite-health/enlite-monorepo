/**
 * 131 F13 — a text field with `error` carries the red border AND aria-invalid="true",
 * like the Combobox does; without `error`, neither.
 */
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { InputWithIcon } from './InputWithIcon';

describe('InputWithIcon — error state (F13)', () => {
  it('error: aria-invalid="true", red border on the wrapper and the message', () => {
    render(<InputWithIcon id="f" aria-label="f" error="Campo inválido" />);
    const input = screen.getByLabelText('f');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input.parentElement?.className).toContain('border-red-500');
    expect(screen.getByText('Campo inválido')).toBeInTheDocument();
  });

  it('no error: no aria-invalid and no red border', () => {
    render(<InputWithIcon id="f" aria-label="f" />);
    const input = screen.getByLabelText('f');
    expect(input).not.toHaveAttribute('aria-invalid');
    expect(input.parentElement?.className).not.toContain('border-red-500');
  });
});
