// Salah prayer texts are kept as a small, extendable catalog. Each prayer has
// one Arabic wording and its English meaning; both are tracked word by word.
// The opening supplications below are alternatives, so each is its own entry.

export const salahCategories = [
  {
    id: 'opening',
    title: 'Opening supplication',
    arabicTitle: 'دعاء الاستفتاح',
    intro: 'Recite one after the opening takbir, before Surah al-Fatihah.',
    prayers: [
      {
        id: 'allahumma-baid',
        label: 'Allahumma bā‘id baynī…',
        arabicLabel: 'اللَّهُمَّ بَاعِدْ بَيْنِي…',
        summary: 'Distance me from my sins',
        source: 'Sahih al-Bukhari 744; Sahih Muslim 598',
        ar: 'اللَّهُمَّ بَاعِدْ بَيْنِي وَبَيْنَ خَطَايَايَ كَمَا بَاعَدْتَ بَيْنَ الْمَشْرِقِ وَالْمَغْرِبِ، اللَّهُمَّ نَقِّنِي مِنَ الْخَطَايَا كَمَا يُنَقَّى الثَّوْبُ الْأَبْيَضُ مِنَ الدَّنَسِ، اللَّهُمَّ اغْسِلْنِي مِنَ الْخَطَايَا بِالثَّلْجِ وَالْمَاءِ وَالْبَرَدِ.',
        en: 'O Allah, distance me from my sins as You have distanced the East from the West. O Allah, purify me from my sins as a white garment is purified from dirt. O Allah, wash me of my sins with snow, water, and hail.',
      },
      {
        id: 'wajjahtu-wajhiya',
        label: 'Wajjahtu wajhiya…',
        arabicLabel: 'وَجَّهْتُ وَجْهِيَ…',
        summary: 'I turn my face to You',
        source: 'Sahih Muslim 771a',
        ar: 'وَجَّهْتُ وَجْهِيَ لِلَّذِي فَطَرَ السَّمَاوَاتِ وَالْأَرْضَ حَنِيفًا وَمَا أَنَا مِنَ الْمُشْرِكِينَ، إِنَّ صَلَاتِي وَنُسُكِي وَمَحْيَايَ وَمَمَاتِي لِلَّهِ رَبِّ الْعَالَمِينَ، لَا شَرِيكَ لَهُ وَبِذَلِكَ أُمِرْتُ وَأَنَا مِنَ الْمُسْلِمِينَ، اللَّهُمَّ أَنْتَ الْمَلِكُ لَا إِلَهَ إِلَّا أَنْتَ، أَنْتَ رَبِّي وَأَنَا عَبْدُكَ، ظَلَمْتُ نَفْسِي وَاعْتَرَفْتُ بِذَنْبِي فَاغْفِرْ لِي ذُنُوبِي جَمِيعًا إِنَّهُ لَا يَغْفِرُ الذُّنُوبَ إِلَّا أَنْتَ، وَاهْدِنِي لِأَحْسَنِ الْأَخْلَاقِ لَا يَهْدِي لِأَحْسَنِهَا إِلَّا أَنْتَ، وَاصْرِفْ عَنِّي سَيِّئَهَا لَا يَصْرِفُ عَنِّي سَيِّئَهَا إِلَّا أَنْتَ، لَبَّيْكَ وَسَعْدَيْكَ، وَالْخَيْرُ كُلُّهُ فِي يَدَيْكَ، وَالشَّرُّ لَيْسَ إِلَيْكَ، أَنَا بِكَ وَإِلَيْكَ، تَبَارَكْتَ وَتَعَالَيْتَ، أَسْتَغْفِرُكَ وَأَتُوبُ إِلَيْكَ.',
        en: 'I have turned my face toward the One who created the heavens and the earth, inclining toward truth, and I am not of those who associate others with Allah. Indeed, my prayer, my worship, my living, and my dying are for Allah, Lord of the worlds. He has no partner. Of that I have been commanded, and I am of those who submit. O Allah, You are the Sovereign; there is no deity except You. You are my Lord, and I am Your servant. I have wronged myself and acknowledged my sin, so forgive me all my sins; none forgives sins except You. Guide me to the best of character; none guides to the best of it except You. Turn away from me its evil; none turns away its evil except You. Here I am at Your service, and all goodness is in Your hands; evil is not attributed to You. In You I seek support, and to You I turn. Blessed and exalted are You. I seek Your forgiveness and repent to You.',
      },
    ],
  },
]

export const salahPrayers = salahCategories.flatMap(category => category.prayers.map(prayer => ({
  ...prayer,
  categoryId: category.id,
  categoryTitle: category.title,
  categoryArabicTitle: category.arabicTitle,
})))

export function findSalahPrayer(id) {
  return salahPrayers.find(prayer => prayer.id === id) ?? salahPrayers[0]
}
