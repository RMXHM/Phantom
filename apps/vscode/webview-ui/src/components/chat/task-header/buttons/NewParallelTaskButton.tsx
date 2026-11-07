import { ZapIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { PLATFORM_CONFIG } from "@/config/platform.config"
import { cn } from "@/lib/utils"

/**
 * Opens a new detached parallel task window (⚡).
 *
 * Sends a lightweight non-gRPC message to the extension host, which delegates
 * to ParallelPanelRegistry.openParallel() to spawn a secondary Cline panel as a
 * sibling editor tab with its own controller.
 */
const NewParallelTaskButton: React.FC<{
	className?: string
	sourcePanelId?: string
}> = ({ className, sourcePanelId }) => {
	const openParallelWindow = () => {
		PLATFORM_CONFIG.postMessage({
			type: "open_parallel_window",
			source_panel_id: sourcePanelId,
			messageType: "user",
		})
	}

	return (
		<Tooltip>
			<TooltipContent side="left">Open a New Parallel Task Window</TooltipContent>
			<TooltipTrigger className={cn("flex items-center", className)}>
				<Button
					aria-label="New Parallel Task"
					onClick={(e) => {
						e.preventDefault()
						e.stopPropagation()
						openParallelWindow()
					}}
					size="icon"
					variant="icon">
					<ZapIcon />
				</Button>
			</TooltipTrigger>
		</Tooltip>
	)
}

export default NewParallelTaskButton
