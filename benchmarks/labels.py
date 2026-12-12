"""Build display labels from the beginning of the official category file."""

import csv
import hashlib
import io
from pathlib import Path

names = {
    "影视综": "영화·방송",
    "音乐": "음악",
    "运动": "스포츠",
    "喜剧": "코미디",
    "二次元": "애니·만화",
    "游戏": "게임",
    "短剧": "숏드라마",
    "健身": "피트니스",
    "美食": "음식",
    "时尚": "패션",
    "舞蹈": "댄스",
    "读书": "독서",
    "明星娱乐": "연예",
    "颜值": "인물",
    "汽车": "자동차",
    "房产家居": "집·인테리어",
    "宠物": "반려동물",
    "美妆": "뷰티",
    "情感": "관계",
    "高新数码": "IT·기기",
    "其他": "기타",
    "生活": "일상",
    "自拍": "셀카",
    "民生资讯": "생활뉴스",
    "教育": "교육",
    "星座命理": "별자리",
    "军事": "국방",
    "艺术": "예술",
    "旅游": "여행",
    "科学与法律": "과학·법",
    "财经": "경제",
    "健康": "건강",
    "摄影": "사진",
    "奇人异象": "이색영상",
    "人文": "인문",
    "亲子": "가족",
    "三农": "농촌",
    "时政资讯": "시사",
}
fine = {
    "电视剧": "TV드라마",
    "动画": "애니메이션",
    "多人在线战术竞技游戏（MOBA）": "MOBA",
    "球类运动": "구기종목",
    "二次元酷图": "일러스트",
    "电影": "영화",
    "美食教程": "요리법",
    "喜剧段子": "상황극",
    "音乐演唱": "노래",
    "娱乐八卦": "연예소식",
    "吃鸡游戏": "배틀로얄",
    "宠物日常记录": "반려동물",
    "休闲舞蹈": "댄스",
    "社会事件": "사회",
    "情感关系": "관계",
    "穿搭": "스타일링",
    "国内生活": "일상",
    "美食日常": "음식기록",
    "美食探店": "맛집",
    "彩妆": "메이크업",
    "校园短剧": "학교극",
    "颜值随拍": "인물",
    "都市短剧": "도시극",
    "户外美食": "야외요리",
    "音乐点评分享": "음악리뷰",
    "家庭短剧": "가족극",
    "旅游种草": "여행지",
    "科学": "과학",
    "选车": "차고르기",
    "沙盒游戏": "샌드박스",
    "历史": "역사",
    "丽人": "인물",
    "绘画": "그림",
    "晒娃": "육아",
    "舞蹈日常": "춤연습",
    "枪战射击": "슈팅게임",
    "搞笑配音": "코믹더빙",
    "主题摄影": "테마사진",
    "动作角色扮演游戏（ARPG）": "액션RPG",
    "科技数码产品": "전자기기",
    "手艺": "공예",
    "旅游玩法": "여행팁",
    "搏击运动": "격투스포츠",
    "书法": "서예",
}


def read_labels(path: Path):
    data = path.read_bytes()
    if (
        hashlib.sha256(data).hexdigest()
        != "1971b8bc8372d3d086007bc72f242f6ed1c6fc65b4f1e3a31569c8056fdaec25"
    ):
        raise ValueError("Expected the first 1,120,001 bytes of kuairand_video_categories.csv")
    r = csv.DictReader(io.StringIO(data.rsplit(b"\n", 1)[0].decode("utf8")))
    labels = {}
    for row in r:
        i = int(row["final_video_id"])
        if i < 7583:
            labels[i] = fine.get(
                row["second_level_category_name"],
                names.get(row["first_level_category_name"], "기타"),
            )
    if len(labels) != 7583:
        raise ValueError("Incomplete KuaiRand categories")
    return labels
