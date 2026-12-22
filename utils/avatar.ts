export interface AvatarOption { id: string; name: string; color?: string }

const colors = (list: Array<[string, string, string]>): AvatarOption[] => list.map(([id, name, color]) => ({ id, name, color }));
const styles = (list: Array<[string, string]>): AvatarOption[] => list.map(([id, name]) => ({ id, name }));

/** Everything a person can choose for their character; the first option of each part is the default. */
export const AVATAR_PARTS = {
    skin: { name: '피부색', options: colors([['s2', '밝은 살구', '#ffd9b8'], ['s1', '아주 밝은', '#ffe8d4'], ['s3', '살구', '#f5c39b'], ['s4', '황토', '#e0a97c'], ['s5', '구릿빛', '#c48a5e'], ['s6', '짙은 갈색', '#8f5d3b']]) },
    hairStyle: { name: '머리 모양', options: styles([['short', '짧은 머리'], ['crop', '아주 짧은 머리'], ['side', '옆 가르마'], ['bob', '단발'], ['long', '긴 생머리'], ['ponytail', '포니테일'], ['twin', '양갈래'], ['bun', '올림머리'], ['curly', '곱슬머리'], ['perm', '파마 머리'], ['spiky', '삐죽 머리'], ['bald', '민머리']]) },
    hairColor: { name: '머리색', options: colors([['black', '검정', '#2b2b33'], ['darkbrown', '진갈색', '#4a3327'], ['brown', '갈색', '#7a5236'], ['lightbrown', '밝은 갈색', '#a8774d'], ['blonde', '금발', '#e3c16f'], ['gray', '회색', '#9aa1ab'], ['white', '백발', '#e8e8ee'], ['red', '붉은색', '#b5533c'], ['navy', '남색', '#34437a'], ['pink', '분홍', '#e79ab5']]) },
    eyes: { name: '눈', options: styles([['dot', '동그란 눈'], ['big', '큰 눈'], ['smile', '웃는 눈'], ['sleepy', '졸린 눈'], ['wide', '또렷한 눈']]) },
    mouth: { name: '입', options: styles([['smile', '미소'], ['open', '활짝'], ['neutral', '다문 입'], ['small', '작은 입']]) },
    cheeks: { name: '볼', options: styles([['blush', '발그레'], ['none', '없음'], ['freckles', '주근깨']]) },
    glasses: { name: '안경', options: styles([['none', '없음'], ['round', '동그란 안경'], ['square', '네모 안경'], ['half', '반무테'], ['sun', '선글라스']]) },
    hat: { name: '머리 장식', options: styles([['none', '없음'], ['cap', '모자(캡)'], ['beanie', '비니'], ['beret', '베레모'], ['headband', '머리띠'], ['ribbon', '리본'], ['bucket', '벙거지']]) },
    top: { name: '상의', options: styles([['tshirt', '티셔츠'], ['shirt', '셔츠'], ['hoodie', '후드티'], ['cardigan', '가디건'], ['vest', '조끼'], ['suit', '정장 재킷'], ['sweater', '니트']]) },
    topColor: { name: '상의 색', options: colors([['blue', '파랑', '#5b8def'], ['white', '흰색', '#f4f6fa'], ['navy', '남색', '#2f4577'], ['gray', '회색', '#8b95a5'], ['green', '초록', '#5fae6e'], ['mint', '민트', '#7fd0c4'], ['yellow', '노랑', '#f0c04a'], ['orange', '주황', '#f0934a'], ['pink', '분홍', '#f3a6b8'], ['purple', '보라', '#9a86d1'], ['red', '빨강', '#d95c4f'], ['black', '검정', '#30343c']]) },
    bottom: { name: '하의', options: styles([['pants', '긴 바지'], ['shorts', '반바지'], ['skirt', '치마'], ['long-skirt', '긴 치마'], ['wide', '통 넓은 바지']]) },
    bottomColor: { name: '하의 색', options: colors([['navy', '남색', '#33456e'], ['black', '검정', '#2c3038'], ['gray', '회색', '#7b8494'], ['beige', '베이지', '#d6c3a1'], ['brown', '갈색', '#7a5a40'], ['denim', '청색', '#5a7fb5'], ['khaki', '카키', '#7d8a5c'], ['white', '흰색', '#eef0f4'], ['wine', '와인', '#8a3f52']]) },
    shoes: { name: '신발', options: colors([['white', '흰 운동화', '#f4f4f6'], ['black', '검정 구두', '#26282e'], ['brown', '갈색 구두', '#6b4a33'], ['red', '빨간 운동화', '#d95c4f'], ['blue', '파란 운동화', '#4f7fd6'], ['yellow', '노란 장화', '#f0c04a']]) },
    accessory: { name: '소품', options: styles([['badge', '사원증'], ['none', '없음'], ['tie', '넥타이'], ['scarf', '목도리'], ['backpack', '배낭'], ['bag', '어깨 가방'], ['apron', '앞치마']]) },
} satisfies Record<string, { name: string; options: AvatarOption[] }>;

export type AvatarPart = keyof typeof AVATAR_PARTS;
export type Avatar = Record<AvatarPart, string>;

const PART_NAMES = Object.keys(AVATAR_PARTS) as AvatarPart[];

export const DEFAULT_AVATAR = Object.fromEntries(PART_NAMES.map(part => [part, AVATAR_PARTS[part].options[0].id])) as Avatar;

export const AVATAR_PRESETS: Array<{ name: string; avatar: Avatar }> = [
    { name: '기본 1', avatar: { ...DEFAULT_AVATAR, hairStyle: 'short', top: 'shirt', topColor: 'blue', bottom: 'pants', accessory: 'badge' } },
    { name: '기본 2', avatar: { ...DEFAULT_AVATAR, hairStyle: 'bob', hairColor: 'darkbrown', top: 'cardigan', topColor: 'pink', bottom: 'skirt', bottomColor: 'beige', accessory: 'badge' } },
    { name: '기본 3', avatar: { ...DEFAULT_AVATAR, hairStyle: 'side', glasses: 'square', top: 'suit', topColor: 'navy', bottomColor: 'black', shoes: 'black', accessory: 'tie' } },
    { name: '기본 4', avatar: { ...DEFAULT_AVATAR, hairStyle: 'ponytail', hairColor: 'brown', eyes: 'smile', top: 'hoodie', topColor: 'mint', bottom: 'wide', bottomColor: 'denim', accessory: 'backpack' } },
];

export function avatarOption(part: AvatarPart, id: string): AvatarOption {
    const options: AvatarOption[] = AVATAR_PARTS[part].options;
    return options.find(option => option.id === id) || options[0];
}

/** A complete avatar: known choices are kept, anything missing or unknown becomes the default for that part. */
export function normalizeAvatar(raw: unknown): Avatar {
    const given = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    return Object.fromEntries(PART_NAMES.map(part => {
        const options: AvatarOption[] = AVATAR_PARTS[part].options;
        return [part, options.some(option => option.id === given[part]) ? given[part] as string : options[0].id];
    })) as Avatar;
}

/** The look of someone who has not made their own character yet: always the same for the same person. */
export function avatarFromSeed(seed: string): Avatar {
    let state = 2166136261;
    for (const char of seed) state = Math.imul(state ^ char.charCodeAt(0), 16777619) >>> 0;
    return Object.fromEntries(PART_NAMES.map(part => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        const options: AvatarOption[] = AVATAR_PARTS[part].options;
        return [part, options[(state >>> 8) % options.length].id];
    })) as Avatar;
}
