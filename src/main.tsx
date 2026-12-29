import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import { LangProvider } from "./i18n";
import "./style.css";

const root = document.getElementById("root");
if (root) {
	createRoot(root).render(
		<LangProvider>
			<App />
		</LangProvider>,
	);
}
