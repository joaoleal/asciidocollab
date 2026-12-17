import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { PdfExportButton } from '@/components/pdf-export-button';
import { tooltipOf } from '../helpers/tooltip';

describe('PdfExportButton', () => {
  test('renders the actionable export trigger when idle', () => {
    render(<PdfExportButton onExport={jest.fn()} isExporting={false} />);
    const button = screen.getByRole('button', { name: /export to pdf/i });
    expect(button).toBeEnabled();
    expect(button).not.toHaveAttribute('aria-busy', 'true');
  });

  test('invokes onExport when the idle trigger is clicked', () => {
    const onExport = jest.fn();
    render(<PdfExportButton onExport={onExport} isExporting={false} />);
    fireEvent.click(screen.getByRole('button', { name: /export to pdf/i }));
    expect(onExport).toHaveBeenCalledTimes(1);
  });

  test('while exporting it is busy, disabled, and surfaces the phase progress', () => {
    render(<PdfExportButton onExport={jest.fn()} isExporting phase="converting" />);
    const button = screen.getByRole('button');
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent(/generating the pdf/i);
  });

  test('shows a cold-start progress message before the first phase arrives', () => {
    render(<PdfExportButton onExport={jest.fn()} isExporting />);
    expect(screen.getByRole('status')).toHaveTextContent(/\w/);
    expect(screen.getByRole('button')).toBeDisabled();
  });

  test('does not invoke onExport while exporting', () => {
    const onExport = jest.fn();
    render(<PdfExportButton onExport={onExport} isExporting phase="preprocessing" />);
    fireEvent.click(screen.getByRole('button'));
    expect(onExport).not.toHaveBeenCalled();
  });

  test('respects the disabled prop when idle', () => {
    const onExport = jest.fn();
    render(<PdfExportButton onExport={onExport} isExporting={false} disabledReason="Open a document first" />);
    const button = screen.getByRole('button', { name: /export to pdf/i });
    expect(button).toBeDisabled();
    expect(tooltipOf(button)).toBe('Open a document first');
    fireEvent.click(button);
    expect(onExport).not.toHaveBeenCalled();
  });
});

describe('PdfExportButton in the compact header', () => {
  test('keeps its name and tooltip when the label collapses to the icon', () => {
    render(<PdfExportButton onExport={jest.fn()} isExporting={false} compact />);
    const button = screen.getByRole('button', { name: 'Export to PDF' });
    expect(tooltipOf(button)).toBe('Export to PDF');
  });

  test('puts the full progress text in the tooltip while exporting', () => {
    render(<PdfExportButton onExport={jest.fn()} isExporting compact />);
    const status = screen.getByRole('status');
    expect(tooltipOf(screen.getByRole('button'))).toBe(status.textContent);
  });
});
