// @vitest-environment jsdom

import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { InfoTip } from './InfoTip'

afterEach(cleanup)

const renderTip = () => {
  render(<InfoTip label="About backups">Backups include every version.</InfoTip>)
  return screen.getByRole('button', { name: 'About backups' })
}

const mouse = (type: 'pointerOver' | 'pointerOut', target: Element) => {
  const event = createEvent[type](target)
  Object.defineProperty(event, 'pointerType', { value: 'mouse' })
  fireEvent(target, event)
}

describe('InfoTip', () => {
  it('opens on focus, describes its button, and closes on blur', () => {
    const button = renderTip()
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.focus(button)
    expect(button.getAttribute('aria-describedby')).toBe(screen.getByRole('tooltip').id)
    fireEvent.blur(button)
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(button.hasAttribute('aria-describedby')).toBe(false)
  })

  it('stays open when a tap both focuses and clicks, then closes on an outside tap', () => {
    const button = renderTip()
    fireEvent.focus(button)
    fireEvent.click(button)
    expect(screen.getByRole('tooltip')).toBeTruthy()
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('closes on a second tap', () => {
    const button = renderTip()
    fireEvent.focus(button)
    fireEvent.click(button)
    fireEvent.click(button)
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.click(button)
    expect(screen.getByRole('tooltip')).toBeTruthy()
  })

  it('closes when the mouse leaves, unless the button was clicked or has focus', () => {
    const button = renderTip()
    mouse('pointerOver', button)
    expect(screen.getByRole('tooltip')).toBeTruthy()
    mouse('pointerOut', button)
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.click(button)
    mouse('pointerOut', button)
    expect(screen.getByRole('tooltip')).toBeTruthy()
    fireEvent.click(button)
    act(() => button.focus())
    mouse('pointerOut', button)
    expect(screen.getByRole('tooltip')).toBeTruthy()
  })

  it('still closes on mouse leave after a second click left the button focused', () => {
    const button = renderTip()
    act(() => button.focus())
    fireEvent.click(button)
    fireEvent.click(button)
    mouse('pointerOver', button)
    expect(screen.getByRole('tooltip')).toBeTruthy()
    mouse('pointerOut', button)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('closes on Escape without passing the key to the page behind it', () => {
    const pageEscape = vi.fn()
    window.addEventListener('keydown', pageEscape)
    const button = renderTip()
    fireEvent.click(button)
    fireEvent.keyDown(button, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(pageEscape).not.toHaveBeenCalled()
    fireEvent.keyDown(button, { key: 'Escape' })
    expect(pageEscape).toHaveBeenCalledOnce()
    window.removeEventListener('keydown', pageEscape)
  })

  it('renders inside an open dialog so it is not hidden behind it', () => {
    render(
      <dialog open aria-label="Settings">
        <InfoTip label="About access">Only this folder.</InfoTip>
      </dialog>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'About access' }))
    expect(screen.getByRole('dialog').contains(screen.getByRole('tooltip'))).toBe(true)
  })
})
