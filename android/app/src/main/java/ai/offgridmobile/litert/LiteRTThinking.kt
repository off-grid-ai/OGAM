package ai.offgridmobile.litert

/**
 * The app starts the system prompt with Gemma's thinking mark when thinking is on (engines.ts wantsLeadingThinkToken).
 * Any other model gets the engine's own switch in its place: the mark is only words to it.
 */
object LiteRTThinking {
    private const val MARK = "<|think|>\n"

    /** The system prompt to send, and the engine's switch: null leaves it alone. */
    fun of(systemPrompt: String, modelName: String): Pair<String, Boolean?> {
        if (modelName.contains("gemma", ignoreCase = true)) return systemPrompt to null
        return systemPrompt.removePrefix(MARK) to systemPrompt.startsWith(MARK)
    }
}
