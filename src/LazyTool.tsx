import { Component, lazy, type ComponentType, Suspense } from "react";
import { useLang } from "./i18n";

function Retry({ retry }: { retry: () => void }) {
	const { lang } = useLang();
	return (
		<div role="alert">
			{lang === "zh"
				? "工具加载失败，当前会话已保留。"
				: "Tool failed to load. Your session is still open."}
			<button onClick={retry}>{lang === "zh" ? "重试" : "Retry"}</button>
		</div>
	);
}

// Scope failures to the tool. A rejected React.lazy component retains the
// rejection, so an explicit retry needs a new component as well as a new URL.
export function lazyTool<P extends object>(
	load: () => Promise<{ default: ComponentType<P> }>,
) {
	return class ToolBoundary extends Component<P> {
		state = { failed: false, Tool: lazy(load) };
		static getDerivedStateFromError() {
			return { failed: true };
		}
		render() {
			if (this.state.failed)
				return (
					<Retry
						retry={() => this.setState({ failed: false, Tool: lazy(load) })}
					/>
				);
			const Tool = this.state.Tool as ComponentType<P>;
			return (
				<Suspense>
					<Tool {...this.props} />
				</Suspense>
			);
		}
	};
}
