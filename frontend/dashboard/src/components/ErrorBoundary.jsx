import { Component } from "react";

// Error boundaries still have to be class components: only a class can catch
// a render error from its children. Without one, a crash in any page unmounts
// the whole dashboard and leaves a blank screen.
export default class ErrorBoundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error("Dashboard page crashed", error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    // A page chunk that failed to download (offline, or a new release replaced the file) stays failed:
    // lazy() keeps the rejected import. Only a full reload fetches the current files.
    const chunkFailed = /dynamically imported module|module script failed|Failed to fetch|Unable to preload/i.test(error.message);
    return (
      <div role="alert" style={{ background: "#fff", borderRadius: 10, padding: 16 }}>
        <h2 style={{ marginTop: 0 }}>This page could not be shown</h2>
        <p style={{ color: "#DC2626" }}>{chunkFailed ? "This part of the dashboard could not be downloaded." : error.message}</p>
        {chunkFailed
          ? <button type="button" onClick={() => window.location.reload()}>Reload the dashboard</button>
          : <button type="button" onClick={() => this.setState({ error: null })}>Try again</button>}
      </div>
    );
  }
}
