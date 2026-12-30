import { LoaderCircle, Trash2, X } from "lucide-react";
import { useLang } from "../i18n";
import { diagnostic } from "../i18n/diagnostics";
import { Mapping, type Request } from "../Mapping";
import { HelpContent } from "./HelpContent";

export function AppModal({
	pending,
	busy,
	dialog,
	warnings,
	hasTracks,
	onCancel,
	onClose,
	onReset,
	onExport,
}: {
	pending?: Request;
	busy: string;
	dialog: string;
	warnings: string[];
	hasTracks: boolean;
	onCancel: () => void;
	onClose: () => void;
	onReset: () => void;
	onExport: (ext: string) => void;
}) {
	const { lang, t } = useLang();
	return (
		<div className="shade">
			<div
				className={`modal${!pending && !busy && dialog === "Help" ? " modal-help" : ""}`}
			>
				{pending ? (
					<Mapping request={pending} key={pending.name} />
				) : busy ? (
					<>
						<h3>
							<LoaderCircle className="spin" />
							{diagnostic(busy, lang)}
						</h3>
						<button onClick={onCancel}>{t("Cancel")}</button>
					</>
				) : (
					<>
						<button className="close" title={t("Close")} onClick={onClose}>
							<X />
						</button>
						<h2>
							{dialog === "Help" ||
							dialog === "Import report" ||
							dialog === "New session" ||
							dialog === "Export copy"
								? t(dialog)
								: diagnostic(dialog, lang)}
						</h2>
						{dialog === "Help" && <HelpContent />}
						{dialog === "Import report" &&
							[...new Set(warnings)].map((w) => (
								<p key={w}>{diagnostic(w, lang)}</p>
							))}
						{dialog === "New session" && (
							<>
								<p>{t("Remove all assets and unsaved edits from this tab?")}</p>
								<button className="primary" onClick={onReset}>
									<Trash2 />
									{t("Clear session")}
								</button>
							</>
						)}
						{dialog === "Export copy" && (
							<>
								<p>
									{t(
										"Export the displayed pose sequence in m, rad, XYZW, Z-up. JSON and NPZ include joint names, times and object tracks. CSV loses object names. NPY stores only root + joints, without timing.",
									)}
								</p>
								<p>
									{t(
										"JSON and NPZ keep valid contact data and complete joint velocities and efforts. Meshes and extra source fields are omitted.",
									)}
								</p>
								<div className="row">
									{["json", "npz", "csv", "npy"].map((x) => (
										<button
											className="secondary"
											disabled={x === "npy" && hasTracks}
											key={x}
											onClick={() => onExport(x)}
										>
											{x.toUpperCase()}
										</button>
									))}
								</div>
							</>
						)}
					</>
				)}
			</div>
		</div>
	);
}
