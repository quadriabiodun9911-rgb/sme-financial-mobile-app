import React from 'react';
import { render, fireEvent } from '@testing-library/react-native';
import NextStepLink from '../src/components/NextStepLink';

// First real component-render test in this repo -- @testing-library/react-native
// was an installed, unused dependency (confirmed by this session's whole-app
// assessment: zero render() calls anywhere). NextStepLink is a good first
// target: pure, props-driven, zero context dependency, and reused across 7+
// call sites per its own comment, so a regression here is a regression
// everywhere it's used.

describe('NextStepLink', () => {
    it('renders the given text with a trailing arrow', () => {
        const { getByText } = render(<NextStepLink text="Check Forecast" onPress={() => {}} />);
        expect(getByText('Check Forecast →')).toBeTruthy();
    });

    it('strips a trailing arrow the caller already added, instead of doubling it', () => {
        const { getByText } = render(<NextStepLink text="Check Forecast →" onPress={() => {}} />);
        expect(getByText('Check Forecast →')).toBeTruthy();
    });

    it('leaves a mid-sentence arrow alone', () => {
        const { getByText } = render(<NextStepLink text="profit → cash picture" onPress={() => {}} />);
        expect(getByText('profit → cash picture →')).toBeTruthy();
    });

    it('calls onPress when tapped', () => {
        const onPress = jest.fn();
        const { getByText } = render(<NextStepLink text="Go" onPress={onPress} />);
        fireEvent.press(getByText('Go →'));
        expect(onPress).toHaveBeenCalledTimes(1);
    });
});
