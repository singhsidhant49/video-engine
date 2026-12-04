import test from 'node:test';
import assert from 'node:assert/strict';

import { conciseThumbnailText, scoreHookQuality, selectStrongestHook, splitThumbnailTextLines } from '../src/services/creativeQuality.js';
import { strengthenPlanHook } from '../src/services/aiDirectorService.js';
import { buildVideoHashtags, enhanceVideoPackageWithThumbnails, generateVideoPackage } from '../src/services/thumbnailGenerator.js';
import { planThumbnailConcepts, sanitizeCuratedThumbnailText, sanitizeVisualConceptNoText, scoreThumbnailConcept, validateThumbnailConcept } from '../src/services/thumbnailPlanner.js';
import { buildThumbnailHeroPrompt, generateThumbnailHeroImage } from '../src/services/thumbnailImageService.js';

test('hook scoring rejects generic filler and selects concrete tension', () => {
  const generic = scoreHookQuality('Have you ever wondered about sleep?', { topic: 'sleep and memory' });
  const concrete = scoreHookQuality('Your brain stores memories all day, but sleep decides which ones you lose.', { topic: 'sleep and memory' });
  assert.ok(concrete.score >= generic.score + 30);
  assert.ok(generic.weaknesses.includes('generic_opener'));
  const selected = selectStrongestHook([
    'In this video, we explore memory.',
    'Your brain stores memories all day, but sleep decides which ones you lose.',
  ], { topic: 'sleep and memory' });
  assert.equal(selected.index, 1);
});

test('weak opening is replaced only by a materially stronger LLM candidate', async () => {
  const plan = { scenes: [{ narration: 'Today we will talk about sleep.' }, { narration: 'Sleep has several stages.' }] };
  const repaired = await strengthenPlanHook(plan, {
    topic: 'sleep and memory',
    llm: { name: 'mock' },
    call: async () => ({ candidates: [
      { narration: 'Welcome back to our sleep video.' },
      { narration: 'Your brain stores memories all day, but sleep decides which ones you lose.' },
      { narration: 'Sleep is very interesting.' },
    ] }),
  });
  assert.match(repaired.scenes[0].narration, /sleep decides/i);
  assert.equal(repaired.scenes.length, 2);
  assert.equal(repaired.hookQuality.repaired, true);
});

test('thumbnail package uses concise topic-specific copy and ranked title options', () => {
  assert.equal(conciseThumbnailText('The truth about your sleeping brain', { maxWords: 4 }), 'TRUTH SLEEPING BRAIN');
  const plan = {
    title: 'The Truth About Sleep',
    titleOptions: ['Why Sleep Chooses Which Memories Survive', 'An Overview of Sleep'],
    topic: 'sleep and memory',
    scenes: [
      { id: 's1', narration: 'Your brain stores memories all day, but sleep decides which ones you lose.', purpose: 'hook' },
      { id: 's2', narration: 'Deep sleep stabilizes selected memory traces.', purpose: 'payoff' },
    ],
  };
  const result = generateVideoPackage(plan, { fps: 30, clips: [{ sceneId: 's1', from: 0 }] });
  assert.equal(result.title, 'Why Sleep Chooses Which Memories Survive');
  assert.ok(result.thumbnails.every((item) => item.overlayText.split(/\s+/).length <= 4));
  assert.ok(result.thumbnails.every((item) => !/HOW IT HAPPENED|DATA GRAPHIC/i.test(item.overlayText)));
  assert.ok(result.titleOptions.every((item) => typeof item === 'string'));
  assert.equal(result.titleScores[0].value, result.title);
});

test('thumbnail copy removes question filler, never cuts a word, and creates balanced explicit lines', () => {
  assert.equal(conciseThumbnailText('Why You Feel Guilty After Doing Nothing'), 'FEEL GUILTY DOING NOTHING');
  assert.equal(conciseThumbnailText('supercalifragilisticexpialidocious consequence'), 'CONSEQUENCE');
  assert.deepEqual(splitThumbnailTextLines('FEEL GUILTY DOING NOTHING'), ['FEEL', 'GUILTY', 'DOING NOTHING']);
  const packaged = generateVideoPackage({
    title: 'Why You Feel Guilty After Doing Nothing', topic: 'guilt after inactivity',
    scenes: [{ id: 'hook', narration: 'You did nothing wrong, yet your body reacts as if you failed.' }],
  }, { fps: 30, clips: [{ sceneId: 'hook', from: 0 }] }, {
    metadata: { thumbnailCandidates: [{ overlayText: 'BREAK THE GUILT' }] },
  });
  assert.equal(packaged.thumbnails[0].overlayText, 'BREAK GUILT');
});

test('an explicitly text-free thumbnail experiment never invents fallback copy', () => {
  const packaged = generateVideoPackage({
    topic: 'Calm breathing',
    title: 'A Gentle Breathing Practice',
    scenes: [{ id: 'one', narration: 'Let your shoulders soften.' }],
  }, { fps: 30, clips: [] }, {
    metadata: { thumbnailOverlayText: '', thumbnailTextMode: 'none' },
  });
  assert.equal(packaged.thumbnails[0].textMode, 'none');
});

test('thumbnail planner creates high-CTR curiosity specs and validation rejects generic, cluttered, or truncated copy', async () => {
  assert.equal(sanitizeCuratedThumbnailText("Your brain won't stop"), "YOUR BRAIN WON'T STOP");
  assert.equal(sanitizeCuratedThumbnailText('Loses money on every'), 'LOSES MONEY');

  const badShort = validateThumbnailConcept({
    thumbnailText: 'BEFORE AFTER',
    visualConcept: 'Split screen grid collage with tiny dashboard text',
  }, { title: 'The Psychology Of Overthinking' });
  assert.equal(badShort.valid, false);
  assert.ok(badShort.issues.some((i) => i.code === 'thumbnail_generic_copy'));
  assert.ok(badShort.issues.some((i) => i.code === 'thumbnail_visual_clutter'));

  const planned = await planThumbnailConcepts({
    title: 'Understanding The Psychology Of Overthinking',
    topic: 'Overthinking loops at night',
    hook: 'Why does your brain keep replaying every embarrassment at 2 AM?',
    audiencePainDesire: 'People exhausted by racing thoughts who want mental quiet',
    emotionalAngle: 'frustration and curiosity',
    language: 'en',
    llm: { name: 'mock' },
    call: async () => ({
      concepts: [
        {
          hook: 'Why your brain locks into 2 AM replay loops',
          thumbnailText: "YOUR BRAIN WON'T STOP",
          visualConcept: 'Close-up exhausted person staring wide-eyed into soft blue bedside glow at 2 AM, blurred dark bedroom behind',
          primarySubject: 'wide-eyed exhausted person in bedside glow',
          emotion: 'anxious exhaustion',
          composition: 'Expressive face on right third, clean dark negative space on left for 4-word headline',
          layout: 'text_left_subject_right',
        },
        {
          hook: 'BEFORE AFTER',
          thumbnailText: 'WHY',
          visualConcept: 'x',
        },
      ],
    }),
  });

  assert.equal(planned.length, 3);
  assert.equal(planned[0].thumbnailText, "YOUR BRAIN WON'T STOP");
  assert.equal(planned[0].validation.valid, true);
  assert.notEqual(planned[1].thumbnailText, 'WHY');
  assert.ok(planned.every((item) => {
    const wc = item.thumbnailText.split(/\s+/).filter(Boolean).length;
    return wc >= 2 && wc <= 5 && item.validation.valid;
  }));

  const heroPrompt = buildThumbnailHeroPrompt({
    concept: planned[0],
    title: 'Understanding The Psychology Of Overthinking',
    topic: 'Overthinking loops at night',
  });
  assert.doesNotMatch(heroPrompt, /YOUR BRAIN WON'T STOP/);
  assert.doesNotMatch(heroPrompt, /Understanding The Psychology Of Overthinking/);
  assert.match(heroPrompt, /wide-eyed exhausted person/);
  assert.match(heroPrompt, /zero baked-in text/i);

  const basePkg = generateVideoPackage({
    title: 'Why People Ignore You',
    topic: 'Social signals of disinterest',
    scenes: [{ id: 's1', narration: 'They never tell you directly, but one habit reveals they checked out.' }],
  }, { fps: 30, clips: [] });
  const enhanced = await enhanceVideoPackageWithThumbnails({
    videoPackage: basePkg,
    plan: { title: 'Why People Ignore You', topic: 'Social signals of disinterest', scenes: [{ narration: 'One quiet shift reveals disinterest.' }] },
    llm: { name: 'mock' },
    call: async () => ({
      concepts: [{
        hook: 'Silent shift when someone loses interest',
        thumbnailText: "THEY'RE LOSING INTEREST",
        visualConcept: 'Close-up person turning slightly away while looking at phone under moody warm cafe light, dark negative space on left',
        primarySubject: 'distracted person turning away',
        emotion: 'quiet rejection',
        composition: 'Subject on right, clean dark contrast space left',
        layout: 'text_left_subject_right',
      }],
    }),
  });
  assert.equal(enhanced.thumbnails[0].thumbnailText, "THEY'RE LOSING INTEREST");
  assert.equal(enhanced.thumbnails[0].overlayText, "THEY'RE LOSING INTEREST");
  assert.equal(enhanced.thumbnails[0].primarySubject, 'distracted person turning away');

  // Hindi thumbnail copy stacks clean balanced lines for highlight pop and rejects awkward inverted Hindi phrasing
  assert.deepEqual(splitThumbnailTextLines('दिमाग रुकता नहीं', { maxLines: 3, maxWords: 5 }), ['दिमाग', 'रुकता नहीं']);
  assert.deepEqual(splitThumbnailTextLines('आलस नहीं यह डर', { maxLines: 3, maxWords: 5 }), ['आलस', 'नहीं', 'यह डर']);
  const awkwardHindi = validateThumbnailConcept({
    thumbnailText: 'डर है असली',
    visualConcept: 'Expressive man at desk with clock behind him in warm lighting and clean dark negative space',
  }, { title: 'आप काम क्यों टालते हैं? सच जानिए', language: 'hi' });
  assert.equal(awkwardHindi.valid, false);

  // Reject title-repeating stubs like "10 सेकंड" or bare count nouns like "3 गलतियाँ"
  const repeatingTitle = validateThumbnailConcept({
    thumbnailText: '10 सेकंड',
    visualConcept: 'Close up furious face with glowing clock',
  }, { title: 'इमोशनल कंट्रोल: रिएक्शन से पहले के 10 सेकंड', language: 'hi' });
  assert.equal(repeatingTitle.valid, false);

  // Non-meditation Shorts never force blank textMode: 'none' even when metadata leaves overlayText empty
  const nonMeditationShortThumbs = await planThumbnailConcepts({
    title: 'सोचने का गलत तरीका',
    topic: 'Cognitive biases',
    hook: 'आपका दिमाग रोज गलत अंदाजा लगाता है।',
    language: 'hi',
    meditation: false,
    metadata: { thumbnailTextMode: 'none' },
    llm: null,
  });
  assert.equal(nonMeditationShortThumbs[0].textMode, 'overlay');
  assert.ok(nonMeditationShortThumbs[0].thumbnailText.length >= 4);

  const shortsPrompt = buildThumbnailHeroPrompt({
    concept: nonMeditationShortThumbs[0],
    title: 'सोचने का गलत तरीका',
    topic: 'Cognitive biases',
    format: 'shorts',
  });
  assert.match(shortsPrompt, /9:16 vertical Shorts/i);

  // Overused Hindi boilerplate slogans like "दिमाग झूठ बोलता है!" are rejected so every video gets topic-specific text
  const clicheRejection = validateThumbnailConcept({
    thumbnailText: 'दिमाग झूठ बोलता है!',
    visualConcept: 'Expressive man alone on bed in dim blue room with strong shadow separation',
  }, { title: 'रात में अकेलापन ज़्यादा क्यों लगता है?', language: 'hi' });
  assert.equal(clicheRejection.valid, false);
  assert.ok(clicheRejection.issues.some((issue) => issue.code === 'thumbnail_generic_copy'));

  let plannerCalls = 0;
  const plannedWithClicheFiltered = await planThumbnailConcepts({
    title: 'रात में अकेलापन ज़्यादा क्यों लगता है?',
    topic: 'रात में अकेलापन',
    hook: 'दिन में आप ठीक होते हैं, रात होते ही मन भारी क्यों लगता है?',
    language: 'hi',
    existing: [{ overlayText: 'रात का बोझ' }],
    llm: { key: 'test', endpoint: 'http://unused', model: 'test', name: 'Test' },
    call: async () => {
      plannerCalls += 1;
      if (plannerCalls === 1) {
        return {
          concepts: [
            {
              hook: 'रात में दिमाग अलग चलता है',
              thumbnailText: 'दिमाग झूठ बोलता है!',
              visualConcept: 'Man sitting alone on bed at night under dim blue lamp light with clean dark left space',
              primarySubject: 'lonely young man on bed',
              emotion: 'melancholy',
              composition: 'Subject right, dark space left',
              layout: 'text_left_subject_right',
            },
          ],
        };
      }
      return {
        concepts: [
          {
            hook: 'रात होते ही खालीपन बढ़ता है',
            thumbnailText: 'रात का भारीपन',
            visualConcept: 'Man sitting alone on bed looking out window in dim blue night glow, dark left space',
            primarySubject: 'lonely young man on bed',
            emotion: 'loneliness',
            composition: 'Subject right, dark space left',
            layout: 'text_left_subject_right',
          },
          {
            hook: 'दिन का शोर छुप जाता है',
            thumbnailText: 'दिन ठीक, रात भारी',
            visualConcept: 'Close-up face lit by phone screen in dark bedroom, deep shadow contrast',
            primarySubject: 'person face in dark bedroom',
            emotion: 'tension',
            composition: 'Subject left, dark space right',
            layout: 'text_right_subject_left',
          },
          {
            hook: 'मन हल्का करने का तरीका',
            thumbnailText: 'खालीपन ऐसे घटेगा',
            visualConcept: 'Person opening curtain toward soft dawn light inside bedroom, dark frame left',
            primarySubject: 'person opening bedroom curtain',
            emotion: 'relief',
            composition: 'Subject right, dark space left',
            layout: 'text_left_subject_right',
          },
        ],
      };
    },
  });
  assert.equal(plannerCalls, 2);
  assert.equal(plannedWithClicheFiltered[0].thumbnailText, 'रात का भारीपन');
  assert.notEqual(plannedWithClicheFiltered[0].thumbnailText, 'दिमाग झूठ बोलता है!');

  // Reject incomplete/truncated Hindi and English phrases instead of silently dropping final verbs
  const truncatedHindi = validateThumbnailConcept({
    thumbnailText: 'रुकिए अभी कुछ होने वाला',
    visualConcept: 'Close-up tense face with clenched jaw and dramatic warm rim light, dark negative space',
  }, { title: 'गुस्से से पहले के 10 सेकंड', language: 'hi' });
  assert.equal(truncatedHindi.valid, false);
  assert.ok(truncatedHindi.issues.some((i) => i.code === 'thumbnail_dangling_phrase' || i.code === 'thumbnail_generic_copy'));

  // Accept complete grammatically finished Hindi phrases (up to 7 words / 44 chars) while rejecting 8+ word bloat or truncated clauses
  const completeSixWordHindi = validateThumbnailConcept({
    thumbnailText: 'बात दिल से क्यों लगती है?',
    visualConcept: 'Young man awake in dark bedroom lit by phone screen, clean negative space left',
  }, { title: 'कुछ लोग हर चीज़ पर ज़्यादा सोचते क्यों हैं?', language: 'hi' });
  assert.equal(completeSixWordHindi.valid, true);

  const completeSevenWordHindi = validateThumbnailConcept({
    thumbnailText: 'क्या आपको छोटा महसूस हो रहा है?',
    visualConcept: 'Person seated quietly at edge of bed in dim blue room, dramatic rim light left',
  }, { title: 'आत्मविश्वास कम होने के पीछे असली मनोविज्ञान', language: 'hi' });
  assert.equal(completeSevenWordHindi.valid, true);

  const completeWaitingHindi = validateThumbnailConcept({
    thumbnailText: 'रुकिए, अभी कुछ होने वाला है',
    visualConcept: 'Tense face in dramatic warm side light against dark left negative space',
  }, { title: 'गुस्से से पहले के 10 सेकंड', language: 'hi' });
  assert.equal(completeWaitingHindi.valid, true);

  assert.equal(splitThumbnailTextLines('क्या आपको छोटा महसूस हो रहा है?', { maxLines: 3, maxWords: 8 }).join(' '), 'क्या आपको छोटा महसूस हो रहा है?');

  const eightWordHindi = validateThumbnailConcept({
    thumbnailText: 'हर समय मुँह खुलने से पहले सोच कर रुक जाइए',
    visualConcept: 'Person raising hand near lips in moody rim light, dark background left',
  }, { title: 'गुस्से से पहले के 10 सेकंड', language: 'hi' });
  assert.equal(eightWordHindi.valid, false);
  assert.ok(eightWordHindi.issues.some((i) => i.code === 'thumbnail_text_too_long'));

  const truncatedEnglish = validateThumbnailConcept({
    thumbnailText: 'BEFORE YOU START GOING TO',
    visualConcept: 'Expressive founder staring at warning red monitor in dark room',
  }, { title: 'Why Startups Fail Early', language: 'en' });
  assert.equal(truncatedEnglish.valid, false);
  assert.ok(truncatedEnglish.issues.some((i) => i.code === 'thumbnail_dangling_phrase'));
});

test('thumbnail contradiction detection, subjectless Hindi rejection, speech-bubble stripping, multi-style scoring, and vision artifact regeneration', async () => {
  // 1. Reject thumbnail text that directly contradicts a myth-busting title
  const contradictingEyeHook = validateThumbnailConcept({
    thumbnailText: 'आँखें झूठ नहीं बोलतीं',
    visualConcept: 'Close-up two men in warm side light, dark left space',
  }, {
    title: 'आँखों से झूठ पकड़ना क्यों काम नहीं करता',
    topic: 'झूठ पहचानने के संकेत',
    language: 'hi',
  });
  assert.equal(contradictingEyeHook.valid, false);
  assert.ok(contradictingEyeHook.issues.some((i) => i.code === 'thumbnail_contradicts_title'));

  // 2. Reject subjectless ambiguous Hindi fragment
  const subjectlessHindi = validateThumbnailConcept({
    thumbnailText: 'दिल से क्यों लगती है?',
    visualConcept: 'Young man awake in dark bedroom with phone glow',
  }, { title: 'कुछ लोग हर चीज़ पर ज़्यादा सोचते क्यों हैं?', language: 'hi' });
  assert.equal(subjectlessHindi.valid, false);
  assert.ok(subjectlessHindi.issues.some((i) => i.code === 'thumbnail_awkward_hindi_phrasing'));

  // 3. Strip speech bubble / text instructions before image generation so no baked gibberish renders
  const cleanedVisual = sanitizeVisualConceptNoText('Man in bed at night with a faint speech bubble with a harsh comment (in Hindi) floating near his head, dramatic blue rim light');
  assert.doesNotMatch(cleanedVisual, /speech bubble|in Hindi/i);
  assert.match(cleanedVisual, /dramatic blue rim light/i);

  // 4. Multi-style planning & 100-point rubric (>=85 accept, 70-84 improve, <70 regenerate)
  const strongConcept = {
    thumbnailStyle: 'comparison',
    hook: 'आँखों की नहीं, कहानी की गलती पकड़ो',
    thumbnailText: 'आँखें धोखा देती हैं',
    visualConcept: 'Two men in tense amber side light, clean dark negative space left, sharp bokeh separation',
    primarySubject: 'two expressive men in tense conversation',
    emotion: 'suspicion and sharp realization',
    composition: 'Subjects on right third, dark negative space left',
    textMode: 'overlay',
  };
  const strongScore = scoreThumbnailConcept(strongConcept, {
    title: 'आँखों से झूठ पकड़ना क्यों काम नहीं करता',
    topic: 'झूठ पहचानने के संकेत',
    language: 'hi',
  });
  assert.ok(strongScore.total >= 85 && strongScore.decision === 'accept', `Expected >=85 accept, got ${strongScore.total}`);

  const weakScore = scoreThumbnailConcept(contradictingEyeHook ? {
    thumbnailText: 'आँखें झूठ नहीं बोलतीं',
    visualConcept: 'Close-up two men',
    textMode: 'overlay',
  } : {}, {
    title: 'आँखों से झूठ पकड़ना क्यों काम नहीं करता',
    language: 'hi',
  });
  assert.ok(weakScore.total < 70 && weakScore.decision === 'regenerate');

  const multiStylePlan = await planThumbnailConcepts({
    title: 'How Dopamine Traps Your Focus',
    topic: 'Dopamine stimulation loop',
    language: 'en',
    llm: null,
  });
  const distinctStyles = new Set(multiStylePlan.map((c) => c.thumbnailStyle));
  assert.ok(distinctStyles.size >= 2, 'Should vary thumbnail styles across concepts');

  // 5. Vision artifact gate triggers clean regeneration when first image has baked text artifacts
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'thumb-art-'));
  try {
    const img1 = path.join(tmpDir, 'bad.png');
    const img2 = path.join(tmpDir, 'clean.png');
    await fs.writeFile(img1, Buffer.alloc(1500, 1));
    await fs.writeFile(img2, Buffer.alloc(1500, 2));
    let attempts = 0;
    const heroResult = await generateThumbnailHeroImage({
      concept: strongConcept,
      title: 'How Dopamine Traps Your Focus',
      topic: 'Dopamine stimulation loop',
      niche: 'psychology',
      runDir: tmpDir,
      thumbnailSettings: { provider: 'replicate', model: 'black-forest-labs/flux-schnell' },
      generateFlux: async () => {
        attempts += 1;
        return { localPath: attempts === 1 ? img1 : img2, model: 'black-forest-labs/flux-schnell', provider: 'replicate' };
      },
      inspectImage: async ({ filePath }) => ({
        checked: true,
        hasTextArtifacts: filePath === img1,
        reason: filePath === img1 ? 'Baked-in letters visible' : '',
      }),
    });
    assert.equal(attempts, 2);
    assert.ok(heroResult?.path);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }

  // 6. Hashtags ignore prompt wrapper instructions (#CreatePublishableYoutube leak regression)
  const tags = buildVideoHashtags({
    title: 'झूठे इंसान की असली पहचान',
    topic: 'Create a complete, publishable YouTube Short titled "आँखों से झूठ पकड़ना क्यों काम नहीं करता" SCRIPT CONTRACT: ...',
    niche: 'Psychology & Human Behavior',
    primaryKeyword: 'झूठ पहचानने के संकेत',
  });
  assert.ok(tags.every((t) => !/CreatePublishable/i.test(t)));

  // 7. Clean SEO descriptions exclude internal audit boilerplate and include #Shorts + complete sentences
  const hindiShortPkg = generateVideoPackage({
    title: 'आँखों से झूठ पकड़ना क्यों काम नहीं करता',
    format: 'shorts',
    language: 'hi',
    script: 'अगर आप सोचते हैं कि झूठा इंसान आँखें चुराता है, तो आप गलत हैं। असली संकेत शब्दों और कहानी की डिटेल में छिपा होता है।',
    scenes: [{ id: 's1', narration: 'अगर आप सोचते हैं कि झूठा इंसान आँखें चुराता है, तो आप गलत हैं।' }],
  }, { fps: 30, clips: [{ id: 'c1', sceneId: 's1', from: 0 }] }, { format: 'shorts' });
  assert.doesNotMatch(hindiShortPkg.description, /No externally verified claim sources|human fact-checking/i);
  assert.match(hindiShortPkg.description, /#Shorts/);
  assert.doesNotMatch(hindiShortPkg.description, /\.\.\.\s*\n/);
  assert.equal(hindiShortPkg.chapters[0].title, 'शुरुआत');
});
