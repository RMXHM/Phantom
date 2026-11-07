import { ExecuteCommandInTerminalRequest, ExecuteCommandInTerminalResponse } from "@shared/proto/host/workspace"
import { getClineTaskShell } from "@utils/shell"
import * as vscode from "vscode"
import { Logger } from "@/shared/services/Logger"

/**
 * Executes a command in a new terminal
 * @param request The request containing the command to execute
 * @returns Response indicating success
 */
export async function executeCommandInTerminal(
	request: ExecuteCommandInTerminalRequest,
): Promise<ExecuteCommandInTerminalResponse> {
	try {
		// Use the Cline task shell (default /bin/bash) so the command runs in a
		// consistent POSIX bash rather than inheriting the user's OS default.
		// undefined (unset setting / Windows) keeps pre-existing behavior.
		const shellPath = getClineTaskShell()

		// Create terminal with fixed options
		const terminalOptions: vscode.TerminalOptions = {
			name: "Cline",
			iconPath: new vscode.ThemeIcon("cline-icon"),
			env: {
				CLINE_ACTIVE: "true",
				// Override $SHELL to match the explicit shell so child processes
				// (make, npm scripts, etc.) that read $SHELL see the same value.
				...(shellPath ? { SHELL: shellPath } : {}),
			},
			...(shellPath ? { shellPath } : {}),
		}

		// Create a new terminal
		const terminal = vscode.window.createTerminal(terminalOptions)

		// Show the terminal to the user
		terminal.show()

		// Send the command to the terminal
		terminal.sendText(request.command, true)

		return ExecuteCommandInTerminalResponse.create({
			success: true,
		})
	} catch (error) {
		Logger.error("Error executing command in terminal:", error)
		return ExecuteCommandInTerminalResponse.create({
			success: false,
		})
	}
}
