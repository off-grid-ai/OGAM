package ai.offgridmobile.vault

/** The boxes of a payment form, and what each is called between the service, the app and its answer. */
enum class CardRole(val wire: String) {
    NUMBER("number"), HOLDER("holder"), EXPIRY("expiry"), MONTH("month"), YEAR("year"), CODE("code")
}

/** What a box accepts: its choices when it is a list, else how long its text may be and its example. */
data class FieldShape(
    val options: List<String> = emptyList(),
    val maxLength: Int = 0,
    val example: String = "",
)

/** What goes into a box: text, or the place of a choice in its list. */
sealed interface FillValue {
    data class Text(val text: String) : FillValue
    data class Choice(val index: Int) : FillValue
}

/** Which boxes on a screen take a payment card, and a card's details written the way each box wants. */
object AutofillCards {
    private val HINTS = mapOf(
        "creditcardnumber" to CardRole.NUMBER, "cc-number" to CardRole.NUMBER,
        "creditcardholdername" to CardRole.HOLDER, "cc-name" to CardRole.HOLDER,
        "creditcardexpirationdate" to CardRole.EXPIRY, "cc-exp" to CardRole.EXPIRY,
        "creditcardexpirationmonth" to CardRole.MONTH, "cc-exp-month" to CardRole.MONTH,
        "creditcardexpirationyear" to CardRole.YEAR, "cc-exp-year" to CardRole.YEAR,
        "creditcardsecuritycode" to CardRole.CODE, "cc-csc" to CardRole.CODE,
    )
    private val NUMBER = Regex("card ?(number|num|no)\\b|\\bcc ?(number|num|no)\\b|credit ?card$|debit ?card$")
    private val HOLDER = Regex("name on card|card ?holder|holder ?name|\\bcc ?name\\b|card ?name")
    private val CODE = Regex("\\b(cvv2?|cvc2?|csc|cvn)\\b|security code|card (verification|code)")
    private val MONTH = Regex("exp\\w* ?(month|mm)\\b|\\bcc ?month\\b|^month$|^mm$")
    private val YEAR = Regex("exp\\w* ?(year|yy(yy)?)\\b|\\bcc ?year\\b|^year$|^yy(yy)?$")
    private val EXPIRY = Regex("expir|\\bexp\\b|\\bexp ?date\\b|mm ?yy|valid (thru|until|to)")
    private val CAMEL = Regex("([a-z])([A-Z])")
    private val BREAK = Regex("[^a-z0-9]+")

    private val MONTHS = listOf("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec")

    fun classify(field: FieldInfo): CardRole? {
        val declared = field.autofillHints.map { it.lowercase() } +
            listOfNotNull(field.html["autocomplete"]?.lowercase()?.split(' ')?.lastOrNull())
        declared.firstNotNullOfOrNull { HINTS[it] }?.let { return it }
        // Any other declared purpose (a phone, a one-time code) is not a card box.
        if (declared.any { it.isNotEmpty() && it !in setOf("on", "off", "personname", "name") }) return null
        for (text in listOfNotNull(field.idEntry, field.html["name"], field.html["id"], field.hint)) {
            byWords(text)?.let { return it }
        }
        return null
    }

    private fun byWords(text: String): CardRole? {
        val words = text.replace(CAMEL, "$1 $2").lowercase().replace(BREAK, " ").trim()
        return when {
            CODE.containsMatchIn(words) -> CardRole.CODE
            HOLDER.containsMatchIn(words) -> CardRole.HOLDER
            MONTH.containsMatchIn(words) && !words.contains("yy") -> CardRole.MONTH
            YEAR.containsMatchIn(words) && !words.contains("mm") -> CardRole.YEAR
            EXPIRY.containsMatchIn(words) -> CardRole.EXPIRY
            NUMBER.containsMatchIn(words) -> CardRole.NUMBER
            else -> null
        }
    }

    /** The card boxes, the first of each role. Empty unless one takes the card's number. */
    fun <Id> pick(fields: List<Pair<Id, FieldInfo>>): Map<CardRole, Id> {
        val found = linkedMapOf<CardRole, Id>()
        for ((id, info) in fields) {
            val role = classify(info) ?: continue
            if (!info.isText && role !in setOf(CardRole.MONTH, CardRole.YEAR, CardRole.EXPIRY)) continue
            if (role !in found) found[role] = id
        }
        return if (CardRole.NUMBER in found) found else emptyMap()
    }

    /** `card` holds number, holder, month (1-12), year (four digits) and code. Null: leave the box. */
    fun valueFor(role: CardRole, card: Map<String, String>, shape: FieldShape): FillValue? {
        val month = card["month"]?.toIntOrNull()?.takeIf { it in 1..12 }
        val year = card["year"]?.toIntOrNull()?.takeIf { it >= 2000 }
        val text = when (role) {
            CardRole.NUMBER, CardRole.HOLDER, CardRole.CODE -> card[role.wire].orEmpty()
            CardRole.MONTH -> {
                if (month == null) return null
                if (shape.options.isNotEmpty()) return choice(shape.options) { monthOf(it) == month }
                twoDigits(month)
            }
            CardRole.YEAR -> {
                if (year == null) return null
                if (shape.options.isNotEmpty()) return choice(shape.options) { yearOf(it) == year }
                if (shortYear(shape)) twoDigits(year % 100) else year.toString()
            }
            CardRole.EXPIRY -> {
                if (month == null || year == null) return null
                if (shape.options.isNotEmpty()) {
                    return choice(shape.options) { it.contains(twoDigits(month)) && it.contains(twoDigits(year % 100)) }
                }
                expiry(month, year, shape)
            }
        }
        if (text.isEmpty() || (shape.maxLength in 1 until text.length)) return null
        return FillValue.Text(text)
    }

    private fun expiry(month: Int, year: Int, shape: FieldShape): String {
        val mm = twoDigits(month)
        val yy = twoDigits(year % 100)
        val example = shape.example.lowercase()
        return when {
            example == "month" -> "$year-$mm"
            shape.maxLength == 4 -> "$mm$yy"
            shape.maxLength == 6 -> "$mm$year"
            example.contains("yyyy") && shape.maxLength != 5 -> "$mm/$year"
            else -> "$mm/$yy"
        }
    }

    private fun shortYear(shape: FieldShape): Boolean =
        shape.maxLength == 2 || (shape.example.contains("yy", true) && !shape.example.contains("yyyy", true))

    /** "03", "3 - March" or "Mar": the month a choice stands for. */
    fun monthOf(option: String): Int? {
        val text = option.trim().lowercase()
        text.takeWhile { it.isDigit() }.toIntOrNull()?.let { return it.takeIf { n -> n in 1..12 } }
        return MONTHS.indexOfFirst { text.startsWith(it) }.takeIf { it >= 0 }?.plus(1)
    }

    private fun yearOf(option: String): Int? = when (val digits = option.filter { it.isDigit() }.toIntOrNull()) {
        null -> null
        in 0..99 -> 2000 + digits
        else -> digits
    }

    private fun choice(options: List<String>, fits: (String) -> Boolean): FillValue? =
        options.indexOfFirst(fits).takeIf { it >= 0 }?.let { FillValue.Choice(it) }

    private fun twoDigits(value: Int): String = value.toString().padStart(2, '0')
}
