package io.github.madmax3553.staticgroot.channels

/*
 * Pools for every channel in channels.json, not only the music ones. Each pool is the
 * output of RuleFilter, then the time-of-day restrictions from Channel.filteredPool,
 * the same two steps tvOS takes before scheduling.
 */
data class ChannelRuntime(
    val definition: ChannelDefinition,
    /** The pool the scheduler packs. Already time-restricted for [hour]. */
    val pool: List<MediaItem>,
    val unrestrictedPool: List<MediaItem> = pool,
) {
    val id: Int get() = definition.id
    val number: Int get() = definition.number
    val name: String get() = definition.name.replace("nostalgex", "StaticGroot", ignoreCase = true)
        .let { if (definition.name == definition.name.uppercase()) it.uppercase() else it }
    val isPremiere: Boolean get() = definition.premiere
}

object ChannelPools {

    fun buildAll(
        config: ChannelConfig,
        items: List<MediaItem>,
        /** Keyed by TMDB id, like tvOS. See [forItem]. */
        enrichment: Map<String, MediaEnrichment> = emptyMap(),
        memberships: ChannelMemberships = ChannelMemberships.EMPTY,
        clock: FilterClock,
    ): List<ChannelRuntime> {
        val cached = items.map { buildFilterCache(it, enrichment.forItem(it)) }
        // Item-level facts (manifest claims, locks, exclusive hits) are computed once here,
        // not once per channel.
        val prepared = RuleFilter.prepare(cached, memberships, config.exclusiveRules)
        val hour = clock.now.hour
        val matchedById = config.channels.associate { ch ->
            ch.id to RuleFilter.filterPrepared(
                pool = prepared,
                rules = ch.rules,
                channelID = ch.id,
                category = ch.category,
                clock = clock,
            )
        }
        // A catch-all channel also takes every title that no channel on air this season carries.
        val today = clock.now.toLocalDate()
        val offSeason = config.bundles
            .filter { it.activeMonths != null && !SeasonalChannels.isInSeason(it.activeMonths, today) }
            .flatMap { it.channelIDs }.toSet()
        return config.channels.map { ch ->
            var matched = matchedById.getValue(ch.id)
            if (ch.rules?.catchAll == true) {
                val carried = HashSet<String>()
                for (other in config.channels) {
                    if (other.id == ch.id || other.id in offSeason) continue
                    matchedById.getValue(other.id).forEach { carried.add(it.id) }
                }
                matched.forEach { carried.add(it.id) }
                matched = matched + items.filter {
                    it.id !in carried && it.librarySource != LibrarySource.MUSIC_VIDEO && it.genres != listOf("Short")
                }
            }
            ChannelRuntime(ch, filteredPool(matched, ch.timeRestrictions, hour), matched)
        }
    }
}
