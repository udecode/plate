/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from 'platejs/test';
import type { NodeJSON } from 'platejs';

jsx;

export const lineHeightValue: readonly NodeJSON[] = (
  <fragment>
    <hheading level={2}>退潮时的阅览室</hheading>
    <hp lineHeight={1.2} spaceAfter={16}>
      春季刊第二稿。禾屿河口的一座旧海关楼改建成了公共图书馆，建筑师没有替读者安排座位，而是让潮水决定人们坐在哪里、朝哪个方向看，又在什么时候起身离开。
    </hp>
    <hheading level={3} keepWithNext spaceBefore={20}>
      1. 从水上抵达
    </hheading>
    <hp lineHeight={2}>
      渡船仍停靠在当年海关官员清点货桶的地方，所以多数读者是从低处走近这座图书馆的。退潮时，石阶一直向下延伸十一级，直到露出的滩涂，整栋楼看上去比正午时高出整整一层。建筑师保留了每一级台阶，包括每天有一半时间浸在水下的那四级。改建之后，管理员在最低一级旁立了一块木牌，每天早晨用粉笔写上当天涨潮的时刻。读者上岸前总会先看一眼，算好自己能在窗边坐到几点。
    </hp>
    <hp lineHeight={1.2} spaceAfter={12} spaceBefore={12}>
      <htext italic>
        田野笔记，3 月 6 日，早上 7 点 40
        分。潮水已退。阅览室里有九个人，书桌前却空无一人。他们把椅子挪到北窗边，看着水道一点点涨满；图书管理员也不再请他们把椅子搬回原处，只是把当天的报纸放到了窗台上，又替他们多开了一盏灯。
      </htext>
    </hp>
    <hp lineHeight={2}>
      北窗是整间屋子里唯一的大开口，当初却差点被取消。最早的方案从屋顶为书架采光，把河口当作一处需要节制的风景。一整个冬天的实地走访改变了这个想法：水面把缓慢移动的光投到天花板上，读者便随着它从一张桌子换到另一张桌子，直到傍晚。后来的图纸只改了一处，却让整间阅览室转了方向，书架退到南墙，长桌全部朝北。
    </hp>
    <hheading level={3} keepWithNext spaceBefore={20}>
      参考文献
    </hheading>
    <hp lineHeight={1.2} spaceAfter={10}>
      Alexander, Christopher, Sara Ishikawa, and Murray Silverstein. A Pattern
      Language: Towns, Buildings, Construction. New York: Oxford University
      Press, 1977.
    </hp>
    <hp lineHeight={1.2} spaceAfter={10}>
      Tanizaki, Jun'ichirō. In Praise of Shadows. Translated by Thomas J. Harper
      and Edward G. Seidensticker. New Haven: Leete's Island Books, 1977.
    </hp>
  </fragment>
);
