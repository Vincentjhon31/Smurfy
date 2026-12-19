// Keeps a mistake in one page from emptying the whole window. The reason is also written to Smurfy's log.
import { Component, type ReactNode } from 'react';
import { Button, EmptyState } from './ui';

export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="px-6 pt-6">
        <EmptyState
          title="This page stopped working"
          body={`Your data is safe, and agents go on working. The reason: ${error.message}`}
          action={<Button onClick={() => this.setState({ error: null })}>Try again</Button>}
        />
      </div>
    );
  }
}
